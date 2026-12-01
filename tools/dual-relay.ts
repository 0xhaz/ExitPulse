import { appendFile } from "node:fs/promises";
import {
  decodeEventLog,
  decodeFunctionData,
  keccak256,
  encodeAbiParameters,
  toFunctionSelector,
} from "viem";
import type { Address, Hex, TransactionReceipt, Log } from "viem";
import type { Deployment } from "../packages/shared/src/manifest";
import { stringify } from "../packages/shared/src/units";
import { LocalChain, artifact, findFrame } from "./local-chain";
import { SYSTEM } from "./dual-fixture";

const IGNORE = BigInt(
  "0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad",
);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export interface RelayFact {
  chain: "base" | "lasna";
  chainId: bigint;
  contractAddress: Address;
  topic0: bigint;
  topic1: bigint;
  topic2: bigint;
  topic3: bigint;
  data: Hex;
  blockNumber: bigint;
  opCode: bigint;
  blockHash: bigint;
  txHash: bigint;
  logIndex: bigint;
  identity: Hex;
}
export interface LocalCallback {
  chainId: bigint;
  engine: Address;
  recipient: Address;
  gasLimit: bigint;
  payload: Hex;
  commandId: string;
  functionName: string;
  transactionHash: Hex;
}
type Subscription = {
  engine: Address;
  chainId: bigint;
  emitter: Address;
  topic0: bigint;
  topic1: bigint;
  topic2: bigint;
  topic3: bigint;
  enabled: boolean;
};
export interface GasSample {
  label: string;
  kind: "reactive" | "callback" | "resume";
  transactionHash: Hex;
  transactionGas: bigint;
  targetGasUsed: bigint;
  targetGasAvailable: bigint;
  success: boolean;
}
export class DualRelay {
  readonly facts: RelayFact[] = [];
  readonly callbacks: LocalCallback[] = [];
  readonly samples: GasSample[] = [];
  readonly dispatches: LocalCallback[] = [];
  private subscriptions = new Map<string, Subscription>();
  private delivered = new Set<string>();
  constructor(
    readonly base: LocalChain,
    readonly lasna: LocalChain,
    readonly m: Deployment,
    readonly operator: Address,
    readonly engineOperator: Address,
    readonly directory: string,
    readonly cron: Address,
  ) {}
  async audit(value: unknown) {
    await appendFile(
      `${this.directory}/relay.jsonl`,
      stringify(value).replace(/\n/g, "") + "\n",
    );
  }
  private subscriptionKey(s: Subscription) {
    return `${s.engine}:${s.chainId}:${s.emitter}:${s.topic0}:${s.topic1}:${s.topic2}:${s.topic3}`.toLowerCase();
  }
  private matches(f: RelayFact) {
    return [...this.subscriptions.values()].some(
      (s) =>
        s.enabled &&
        same(s.engine, this.m.lasna.engine) &&
        (s.chainId === 0n || s.chainId === f.chainId) &&
        (s.emitter === `0x${"0".repeat(40)}` ||
          same(s.emitter, f.contractAddress)) &&
        ([0, 1, 2, 3] as const).every(
          (n) => s[`topic${n}`] === IGNORE || s[`topic${n}`] === f[`topic${n}`],
        ),
    );
  }
  async ingest(chain: "base" | "lasna", receipt: TransactionReceipt) {
    const client = chain === "base" ? this.base.client : this.lasna.client;
    if (
      (await client.getBlock({ blockNumber: receipt.blockNumber })).hash !==
      receipt.blockHash
    )
      throw new Error("Relay receipt changed canonical block");
    for (const log of receipt.logs) {
      if (chain === "lasna" && same(log.address, SYSTEM)) {
        let event;
        try {
          event = decodeEventLog({
            abi: (await artifact("LocalSystem")).abi,
            data: log.data,
            topics: log.topics,
          });
        } catch {
          continue;
        }
        const a = event.args as any;
        if (event.eventName === "LocalSubscription") {
          const s = a as Subscription;
          this.subscriptions.set(this.subscriptionKey(s), s);
          await this.audit({
            type: "subscription",
            ...s,
            transactionHash: log.transactionHash,
          });
        }
        if (event.eventName === "LocalCallbackRequested") {
          if (
            a.chainId !== 84532n ||
            !same(a.engine, this.m.lasna.engine) ||
            !same(a.recipient, this.m.base.executor) ||
            a.gasLimit < 100_000n ||
            a.gasLimit > 2_000_000n
          )
            throw new Error("Unexpected local callback route/gas");
          const call = decodeFunctionData({
            abi: (await artifact("SettlementExecutor")).abi,
            data: a.payload,
          });
          if (
            !["settle", "refresh"].includes(call.functionName) ||
            a.payload.slice(10, 74) !== "0".repeat(64)
          )
            throw new Error("Callback lacks the typed address placeholder");
          const callback: LocalCallback = {
            ...a,
            commandId: String(call.args![1]),
            functionName: call.functionName,
            transactionHash: log.transactionHash,
          };
          this.callbacks.push(callback);
          this.dispatches.push(callback);
          await this.audit({ type: "callback-request", ...callback });
        }
      }
      const expected =
        chain === "base"
          ? [
              this.m.base.target,
              this.m.base.signalAdapter,
              this.m.base.executor,
            ].some((a) => same(a, log.address)) && log.topics.length === 4
          : same(log.address, this.cron) && log.topics.length === 1;
      if (expected) {
        const f = this.fact(chain, log);
        if (this.matches(f)) this.facts.push(f);
        else
          await this.audit({
            type: "not-subscribed",
            identity: f.identity,
            chain,
            emitter: log.address,
          });
      }
    }
  }
  fact(chain: "base" | "lasna", log: Log<bigint, number, false>): RelayFact {
    const chainId = BigInt(this.m[chain].chainId);
    const identity = keccak256(
      encodeAbiParameters(
        [
          { type: "uint256" },
          { type: "address" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
        ],
        [
          chainId,
          log.address,
          BigInt(log.blockHash),
          BigInt(log.transactionHash),
          BigInt(log.logIndex),
        ],
      ),
    );
    return {
      chain,
      chainId,
      contractAddress: log.address,
      topic0: BigInt(log.topics[0]!),
      topic1: BigInt(log.topics[1] ?? "0x0"),
      topic2: BigInt(log.topics[2] ?? "0x0"),
      topic3: BigInt(log.topics[3] ?? "0x0"),
      data: log.data,
      blockNumber: log.blockNumber,
      opCode: BigInt(log.topics.length),
      blockHash: BigInt(log.blockHash),
      txHash: BigInt(log.transactionHash),
      logIndex: BigInt(log.logIndex),
      identity,
    };
  }
  async forward(f: RelayFact, label = "relay origin fact", duplicate = false) {
    if (!duplicate && this.delivered.has(f.identity)) return;
    const receipt = await this.lasna.send(
      "LocalSystem",
      SYSTEM,
      "deliverLog",
      [this.m.lasna.engine, f],
      this.engineOperator,
      { gas: 1_200_000n, label },
    );
    const frame = findFrame(
      await this.lasna.trace(receipt, label),
      this.m.lasna.engine as Address,
      toFunctionSelector(
        "react((uint256,address,uint256,uint256,uint256,uint256,bytes,uint256,uint256,uint256,uint256,uint256))",
      ),
    );
    if (!frame || frame.error || !frame.gasUsed || !frame.gas)
      throw new Error("Missing successful engine call trace");
    const used = BigInt(frame.gasUsed);
    if (used > 900_000n)
      throw new Error("Local reactive execution exceeds documented 900k cap");
    this.samples.push({
      label,
      kind: "reactive",
      transactionHash: receipt.transactionHash,
      transactionGas: receipt.gasUsed,
      targetGasUsed: used,
      targetGasAvailable: BigInt(frame.gas),
      success: true,
    });
    this.delivered.add(f.identity);
    await this.audit({
      type: "fact-delivered",
      identity: f.identity,
      chain: f.chain,
      transactionHash: receipt.transactionHash,
    });
    await this.ingest("lasna", receipt);
  }
  async flush(order: "normal" | "ack-first" = "normal") {
    if (order === "ack-first")
      this.facts.sort(
        (a, b) =>
          Number(same(b.contractAddress, this.m.base.executor)) -
          Number(same(a.contractAddress, this.m.base.executor)),
      );
    let count = 0;
    while (this.facts.length) {
      if (++count > 200) throw new Error("Relay exceeded bounded fact drain");
      await this.forward(this.facts.shift()!);
    }
  }
  take() {
    const c = this.callbacks.shift();
    if (!c) throw new Error("Expected callback was not requested");
    return c;
  }
  async deliver(callback: LocalCallback, label: string, targetGas?: bigint) {
    const budget = targetGas ?? callback.gasLimit - 130_000n;
    const receipt = await this.base.send(
      "LocalProxy",
      this.m.base.callbackProxy as Address,
      "deliverBounded",
      [callback.recipient, callback.engine, callback.payload, budget],
      this.operator,
      { gas: callback.gasLimit + 250_000n, label },
    );
    // Decode only the known local provider event; a successful outer tx can contain a failed target call.
    let success: boolean | undefined;
    for (const log of receipt.logs)
      if (same(log.address, this.m.base.callbackProxy)) {
        try {
          const e = decodeEventLog({
            abi: (await artifact("LocalProxy")).abi,
            data: log.data,
            topics: log.topics,
          });
          if (e.eventName === "LocalCallbackResult")
            success = (e.args as any).success;
        } catch {}
      }
    if (success === undefined)
      throw new Error("Missing bounded callback result");
    const frame = findFrame(
      await this.base.trace(receipt, label),
      callback.recipient,
      callback.payload.slice(0, 10),
    );
    if (!frame?.gasUsed || !frame.gas)
      throw new Error("Missing callback target gas trace");
    this.samples.push({
      label,
      kind: "callback",
      transactionHash: receipt.transactionHash,
      transactionGas: receipt.gasUsed,
      targetGasUsed: BigInt(frame.gasUsed),
      targetGasAvailable: BigInt(frame.gas),
      success,
    });
    await this.audit({
      type: "callback-result",
      commandId: callback.commandId,
      success,
      transactionHash: receipt.transactionHash,
    });
    await this.ingest("base", receipt);
    return { receipt, success };
  }
  async tick(seconds: number) {
    await this.lasna.advance(seconds);
    await this.ingest(
      "lasna",
      await this.lasna.send(
        "LocalCron",
        this.cron,
        "tick",
        [],
        this.engineOperator,
      ),
    );
    await this.flush();
  }
  async resume() {
    const receipt = await this.lasna.send(
      "ExitPulseReactive",
      this.m.lasna.engine as Address,
      "resume",
      [],
      this.engineOperator,
    );
    const frame = findFrame(
      await this.lasna.trace(receipt, "permissionless resume"),
      this.m.lasna.engine as Address,
    );
    if (!frame?.gasUsed || !frame.gas) throw new Error("Missing resume trace");
    this.samples.push({
      label: "permissionless resume",
      kind: "resume",
      transactionHash: receipt.transactionHash,
      transactionGas: receipt.gasUsed,
      targetGasUsed: BigInt(frame.gasUsed),
      targetGasAvailable: BigInt(frame.gas),
      success: true,
    });
    await this.ingest("lasna", receipt);
  }
}
