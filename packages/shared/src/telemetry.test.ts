import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAbiItem } from "viem";
import type { Abi, AbiEvent, Address, Hash, Log } from "viem";
import {
  HistoryReader,
  correlateCommands,
  eventFinality,
  logIdentity,
} from "./history";
import type { HistoryClient, HistoryEvent } from "./history";
import { readFunding, fundingHealth } from "./funding";
import type { FundingClient } from "./funding";
import type { Deployment } from "./manifest";
import { ExitPulseQueue4626Abi } from "./abi/ExitPulseQueue4626";
import { ExitPulseReactiveAbi } from "./abi/ExitPulseReactive";

const address = (n: number) =>
  `0x${n.toString(16).padStart(40, "0")}` as Address;
const hash = (n: bigint | number) =>
  `0x${n.toString(16).padStart(64, "0")}` as Hash;
const m: Deployment = {
  schemaVersion: 2,
  deploymentId: "test",
  mode: "LEGACY_4626",
  environment: "testnet",
  base: {
    chainId: 84532,
    asset: address(1),
    sourceVault: address(2),
    pool: address(3),
    target: address(4),
    signalAdapter: address(5),
    executor: address(6),
    callbackProxy: address(7),
    deploymentBlock: "0",
  },
  lasna: {
    chainId: 5318007,
    engine: address(8),
    system: address(9),
    deploymentBlock: "0",
  },
  parameters: {
    shareDecimals: 6,
    assetDecimals: 6,
    requestLotShares: "1000000",
    minAssetPerShareRay: "1000000000000000000000000000",
    maxSharesPerCallback: "1000000000",
  },
};
function event(
  name: string,
  args: Record<string, unknown>,
  emitter = m.base.target,
  block = 1n,
  index = 0,
  chain: "base" | "lasna" = "base",
): HistoryEvent {
  const abi = (
    chain === "base" ? ExitPulseQueue4626Abi : ExitPulseReactiveAbi
  ) as Abi;
  const item = getAbiItem({ abi, name }) as AbiEvent;
  const fields = item.inputs.filter((i) => !i.indexed);
  const log = {
    address: emitter as Address,
    blockNumber: block,
    blockHash: hash(block),
    transactionHash: hash(block * 100n),
    logIndex: index,
    transactionIndex: 0,
    removed: false,
    data: encodeAbiParameters(
      fields,
      fields.map((i) => args[i.name!]),
    ),
    topics: encodeEventTopics({ abi, eventName: name, args }),
  } as HistoryEvent["log"];
  return {
    chain,
    chainId: m[chain].chainId,
    event: name,
    args,
    log,
    identity: logIdentity(m[chain].chainId, log),
  };
}
function facts() {
  const common = {
    target: m.base.target,
    asset: m.base.asset,
    observedAt: 100n,
    schemaVersion: 2,
  };
  const q = event("QueueSnapshotV2", {
    ...common,
    seq: 10n,
    headEpoch: 1n,
    pendingShares: 100_000_000n,
    quantumShares: 5n,
    isSealed: true,
    settlementPaused: false,
    totalPendingShares: 100_000_000n,
  });
  const l = event(
    "LiquiditySnapshotV2",
    {
      ...common,
      seq: 11n,
      maxExecutableShares: 25_000_000n,
      indicativeAssetPerShareRay: 10n ** 27n,
      sourcePaused: false,
    },
    m.base.signalAdapter,
    2n,
  );
  const d = event(
    "CallbackDispatched",
    {
      commandId: hash(99),
      epoch: 1n,
      queueSeq: 10n,
      liquiditySeq: 11n,
      maxShares: 25_000_000n,
      attempt: 1,
      queueLogId: q.identity,
      liquidityLogId: l.identity,
    },
    m.lasna.engine,
    3n,
    0,
    "lasna",
  );
  const fill = event(
    "CohortFulfilled",
    {
      commandId: hash(99),
      epoch: 1n,
      filledShares: 25_000_000n,
      receivedAssets: 24_000_000n,
      cumulativeFilledShares: 25_000_000n,
      cumulativeProceeds: 24_000_000n,
    },
    m.base.target,
    4n,
  );
  const ack = event(
    "CommandResultV2",
    {
      commandId: hash(99),
      target: m.base.target,
      epoch: 1n,
      result: 0,
      filledShares: 25_000_000n,
      receivedAssets: 24_000_000n,
      queueSeqAfter: 12n,
      liquiditySeqAfter: 13n,
      observedAt: 101n,
      duplicate: false,
    },
    m.base.executor,
    4n,
    1,
  );
  return { q, l, d, fill, ack };
}
class MockHistory implements HistoryClient {
  head = 5002n;
  generation = 0n;
  chainId = 84532;
  logs: Log[] = [];
  ranges: [bigint, bigint][] = [];
  supportedFinality = false;
  async getChainId() {
    return this.chainId;
  }
  async getBlockNumber() {
    return this.head;
  }
  async getBlock(
    args: { blockNumber: bigint } | { blockTag: "safe" | "finalized" },
  ) {
    if ("blockTag" in args) {
      if (!this.supportedFinality) throw new Error("Unsupported tag");
      const number = args.blockTag === "safe" ? 4000n : 3000n;
      return { number, hash: hash(number + this.generation) };
    }
    return {
      number: args.blockNumber,
      hash: hash(args.blockNumber + this.generation),
    };
  }
  async getLogs({
    address: addresses,
    fromBlock,
    toBlock,
  }: {
    address: Address[];
    fromBlock: bigint;
    toBlock: bigint;
  }) {
    if (toBlock - fromBlock >= 200n)
      throw new Error("HTTP 413: eth_getLogs is limited to a 200 range");
    this.ranges.push([fromBlock, toBlock]);
    return this.logs.filter(
      (l) =>
        l.blockNumber! >= fromBlock &&
        l.blockNumber! <= toBlock &&
        addresses.some((a) => a.toLowerCase() === l.address.toLowerCase()),
    );
  }
}
describe("canonical cross-network history", () => {
  it("scans bounded deployment pages, deduplicates log identities and keeps unsupported finality unknown", async () => {
    const client = new MockHistory();
    client.head = 502n;
    const q = facts().q;
    client.logs = [q.log, q.log];
    const reader = new HistoryReader(m, "base", client);
    const first = await reader.scan(1);
    expect(first.nextBlock).toBe(200n);
    expect(first.complete).toBe(false);
    expect(first.events).toHaveLength(1);
    const last = await reader.scan();
    expect(last.complete).toBe(true);
    expect(last.events).toHaveLength(1);
    expect(last.safe).toBe(null);
    expect(last.finalized).toBe(null);
    expect(eventFinality(q, last, false)).toBe("included");
    expect(eventFinality(q, last, true)).toBe("local");
    expect(client.ranges.every(([start, end]) => end - start < 200n)).toBe(
      true,
    );
    expect(client.ranges).toEqual([
      [0n, 199n],
      [200n, 399n],
      [400n, 502n],
    ]);
  });
  it("discards orphaned ancestry and rebuilds from deployment after a reorg", async () => {
    const client = new MockHistory();
    client.head = 5n;
    client.logs = [facts().q.log];
    const reader = new HistoryReader(m, "base", client);
    expect((await reader.scan()).events).toHaveLength(1);
    client.generation = 1000n;
    client.logs = [];
    const next = await reader.scan();
    expect(next.events).toHaveLength(0);
    expect(next.resets).toBe(1);
    expect(next.complete).toBe(true);
    expect(client.ranges.at(-1)).toEqual([0n, 5n]);
  });
  it("rejects noncanonical logs and chain mismatches without advancing past the page", async () => {
    const client = new MockHistory();
    client.head = 5n;
    client.logs = [{ ...facts().q.log, blockHash: hash(999) }];
    const reader = new HistoryReader(m, "base", client);
    await expect(reader.scan()).rejects.toThrow("Noncanonical");
    client.logs = [facts().q.log];
    expect((await reader.scan()).events).toHaveLength(1);
    client.chainId = 1;
    await expect(reader.scan()).rejects.toThrow("chain mismatch");
  });
  it("uses explicit safe/finalized heads and rejects events from the wrong emitter", async () => {
    const client = new MockHistory();
    client.supportedFinality = true;
    client.logs = [{ ...facts().q.log, address: m.base.executor as Address }];
    const result = await new HistoryReader(m, "base", client).scan();
    expect(result.events).toHaveLength(0);
    expect(eventFinality(facts().q, result, false)).toBe("finalized");
  });
});
describe("exact command correlation", () => {
  it("joins reordered facts and retries once economically, retaining duplicate ACKs and cohort claims", () => {
    const { q, l, d, fill, ack } = facts();
    const retry = event(
      "CallbackDispatched",
      { ...d.args, attempt: 2 },
      m.lasna.engine,
      5n,
      0,
      "lasna",
    );
    const duplicate = event(
      "CommandResultV2",
      { ...ack.args, duplicate: true },
      m.base.executor,
      6n,
    );
    const claim = event(
      "AssetsClaimed",
      {
        epoch: 1n,
        controller: address(10),
        receiver: address(10),
        assets: 14_000_000n,
      },
      m.base.target,
      7n,
    );
    const [trace] = correlateCommands([
      retry,
      duplicate,
      l,
      fill,
      q,
      d,
      ack,
      claim,
      fill,
    ]);
    expect(trace.exactFacts).toBe(true);
    expect(trace.dispatches).toHaveLength(2);
    expect(trace.fills).toHaveLength(1);
    expect(trace.results).toHaveLength(2);
    expect(trace.claims).toHaveLength(1);
    expect(trace.issues).toEqual([]);
    expect(trace.state).toBe("Assets reserved");
  });
  it("never substitutes a newer snapshot for a missing exact origin", () => {
    const { l, d } = facts();
    const [trace] = correlateCommands([l, d]);
    expect(trace.queue).toBeUndefined();
    expect(trace.exactFacts).toBe(false);
    expect(trace.state).toBe("Callback pending");
  });
  it("shows no-op outcomes without funded readiness and rejects conflicting retry/result amounts", () => {
    const { q, l, d, ack, fill } = facts();
    const noop = {
      ...ack,
      args: { ...ack.args, result: 2, filledShares: 0n, receivedAssets: 0n },
    };
    expect(correlateCommands([q, l, d, noop])[0].state).toBe(
      "No executable liquidity",
    );
    expect(correlateCommands([q, l, d, noop, fill])[0].state).toBe(
      "Evidence mismatch",
    );
    const wrongRetry = event(
      "CallbackDispatched",
      { ...d.args, maxShares: 1n },
      m.lasna.engine,
      5n,
      0,
      "lasna",
    );
    expect(correlateCommands([q, l, d, wrongRetry])[0].issues).toContain(
      "Retry changed the economic payload.",
    );
    expect(
      correlateCommands([
        q,
        l,
        d,
        { ...fill, args: { ...fill.args, epoch: 2n } },
        ack,
      ])[0].state,
    ).toBe("Evidence mismatch");
    expect(
      correlateCommands([
        q,
        l,
        d,
        { ...fill, args: { ...fill.args, filledShares: 30_000_000n } },
      ])[0].state,
    ).toBe("Evidence mismatch");
  });
});
class MockFunding implements FundingClient {
  chain = 84532;
  identity = m.base.callbackProxy;
  missingCode = false;
  debt = 0n;
  reserve = 12n;
  wrongBlock = false;
  blocks: bigint[] = [];
  async getChainId() {
    return this.chain;
  }
  async getBlock(args: { blockTag: "latest" } | { blockNumber: bigint }) {
    return {
      number: 50n,
      hash: hash(this.wrongBlock && "blockNumber" in args ? 51 : 50),
      timestamp: 1000n,
    };
  }
  async getCode() {
    return this.missingCode ? ("0x" as const) : ("0x1234" as const);
  }
  async getBalance() {
    return 7n;
  }
  async readContract(args: {
    address: Address;
    abi: Abi;
    functionName: string;
    blockNumber: bigint;
  }) {
    this.blocks.push(args.blockNumber);
    const values: Record<string, unknown> = {
      _SERVICE_PROVIDER: this.identity,
      _CALLBACK_SENDER: m.lasna.engine,
      target: m.base.target,
      signal: m.base.signalAdapter,
      reserves: this.reserve,
      debt: this.debt,
      _extraGas: 80000n,
      _maxChargeGas: 50000n,
      _gasPriceCoeffPer1000: 1100n,
    };
    if (!(args.functionName in values)) throw new Error("Unknown method");
    return values[args.functionName];
  }
}
describe("provider accounting", () => {
  it("reports engine flight, barriers and recovery state and rejects malformed flight data", async () => {
    class EngineClient extends MockFunding {
      chain = 5318007;
      identity = m.lasna.system;
      malformed = false;
      async readContract(args: Parameters<FundingClient["readContract"]>[0]) {
        const values: Record<string, unknown> = {
          originChainId: 84532n,
          asset: m.base.asset,
          executor: m.base.executor,
          activated: true,
          recoverySuspended: true,
          cronEnabled: false,
          lastResume: 900n,
          refreshes: 6,
          requiredQueueSeq: 12n,
          requiredLiquiditySeq: 13n,
          queue: [10n, 1n, 100n, 5n, true, false, hash(1), 900n, 900n],
          capacity: [11n, 25n, 1n, false, hash(2), 900n, 900n],
          flight: [
            hash(99),
            1n,
            25n,
            10n,
            11n,
            900n,
            3,
            this.malformed ? "false" : true,
          ],
        };
        return args.functionName in values
          ? values[args.functionName]
          : super.readContract(args);
      }
    }
    const client = new EngineClient();
    const data = await readFunding(client, m, "lasna");
    expect(data.inFlight).toBe(true);
    expect(data.suspended).toBe(true);
    expect(data.cronEnabled).toBe(false);
    expect(data.commandId).toBe(hash(99));
    expect(data.retries).toBe(3n);
    expect(data.requiredQueueSeq).toBe(12n);
    expect(data.liquiditySeq).toBe(11n);
    client.malformed = true;
    await expect(readFunding(client, m, "lasna")).rejects.toThrow(
      "Invalid engine state",
    );
  });
  it("separates native balance, reserve and debt at a single canonical block", async () => {
    const client = new MockFunding();
    client.debt = 5n;
    const result = await readFunding(client, m, "base");
    expect(result.nativeBalance).toBe(7n);
    expect(result.reserve).toBe(12n);
    expect(result.debt).toBe(5n);
    expect(new Set(client.blocks)).toEqual(new Set([50n]));
    expect(fundingHealth(result)).toContain("debt outstanding");
    expect(fundingHealth({ ...result, debt: 0n })).toContain(
      "budget unmeasured",
    );
    expect(fundingHealth({ ...result, debt: 0n, reserve: 0n })).toBe(
      "No provider reserve",
    );
  });
  it("disables actions for the wrong chain/provider, missing bytecode, or reorged snapshot", async () => {
    const client = new MockFunding();
    client.chain = 1;
    await expect(readFunding(client, m, "base")).rejects.toThrow(
      "chain mismatch",
    );
    client.chain = 84532;
    client.identity = address(99);
    await expect(readFunding(client, m, "base")).rejects.toThrow(
      "identity mismatch",
    );
    client.identity = m.base.callbackProxy;
    client.missingCode = true;
    await expect(readFunding(client, m, "base")).rejects.toThrow("bytecode");
    client.missingCode = false;
    client.wrongBlock = true;
    await expect(readFunding(client, m, "base")).rejects.toThrow(
      "snapshot changed",
    );
  });
});
