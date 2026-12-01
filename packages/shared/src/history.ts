import { decodeEventLog, encodeAbiParameters, keccak256 } from "viem";
import type { Abi, Address, Hash, Log } from "viem";
import type { Deployment } from "./manifest";
import { ExitPulseQueue4626Abi } from "./abi/ExitPulseQueue4626";
import { LiquiditySignalAdapterAbi } from "./abi/LiquiditySignalAdapter";
import { SettlementExecutorAbi } from "./abi/SettlementExecutor";
import { ExitPulseReactiveAbi } from "./abi/ExitPulseReactive";

export type HistoryChain = "base" | "lasna";
export const LOG_PAGE_BLOCKS = 200n;
export type Finality = "included" | "safe" | "finalized" | "local";
export interface HistoryClient {
  getChainId(): Promise<number>;
  getBlockNumber(args?: { cacheTime?: number }): Promise<bigint>;
  getLogs(args: {
    address: Address[];
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<Log[]>;
  getBlock(
    args: { blockNumber: bigint } | { blockTag: "safe" | "finalized" },
  ): Promise<{ hash: Hash | null; number: bigint | null }>;
}
export interface HistoryEvent {
  chain: HistoryChain;
  chainId: number;
  event: string;
  args: Record<string, unknown>;
  identity: Hash;
  log: Log<bigint, number, false>;
}
export interface HistorySnapshot {
  events: HistoryEvent[];
  head: bigint;
  nextBlock: bigint;
  complete: boolean;
  safe: bigint | null;
  finalized: bigint | null;
  resets: number;
}
export function logIdentity(
  chainId: number,
  log: Pick<
    HistoryEvent["log"],
    "address" | "blockHash" | "transactionHash" | "logIndex"
  >,
): Hash {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [
        BigInt(chainId),
        log.address,
        BigInt(log.blockHash),
        BigInt(log.transactionHash),
        BigInt(log.logIndex),
      ],
    ),
  );
}

export function historyEmitters(m: Deployment, chain: HistoryChain) {
  const b = m.base;
  return chain === "base"
    ? [
        {
          address: b.target as Address,
          abi: ExitPulseQueue4626Abi as Abi,
          events: [
            "QueueSnapshotV2",
            "ExitRequested",
            "CohortSealed",
            "CohortFulfilled",
            "AssetsClaimed",
          ],
        },
        {
          address: b.signalAdapter as Address,
          abi: LiquiditySignalAdapterAbi as Abi,
          events: ["LiquiditySnapshotV2"],
        },
        {
          address: b.executor as Address,
          abi: SettlementExecutorAbi as Abi,
          events: ["CommandResultV2"],
        },
      ]
    : [
        {
          address: m.lasna.engine as Address,
          abi: ExitPulseReactiveAbi as Abi,
          events: ["CallbackDispatched", "RecoveryRequired"],
        },
      ];
}

// One instance per deployment, RPC and chain. Each call advances at most four
// 200-block pages respect Base's public RPC limit. Cached ancestry is checked
// before accepting incremental logs.
export class HistoryReader {
  private cursor: bigint;
  private anchor: { number: bigint; hash: Hash } | null = null;
  private events = new Map<Hash, HistoryEvent>();
  private resets = 0;
  constructor(
    private manifest: Deployment,
    readonly chain: HistoryChain,
    private client: HistoryClient,
  ) {
    this.cursor = BigInt(manifest[chain].deploymentBlock);
  }
  async scan(maxPages = 4): Promise<HistorySnapshot> {
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 16)
      throw new Error("Invalid history page limit");
    const expectedChain = this.manifest[this.chain].chainId;
    if ((await this.client.getChainId()) !== expectedChain)
      throw new Error("History RPC chain mismatch");
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    if (this.anchor) {
      const anchor =
        this.anchor.number > head
          ? null
          : await this.client.getBlock({ blockNumber: this.anchor.number });
      if (
        !anchor ||
        anchor.hash?.toLowerCase() !== this.anchor.hash.toLowerCase()
      ) {
        // Rebuild from deployment rather than guessing the depth of a reorg.
        this.events.clear();
        this.cursor = BigInt(this.manifest[this.chain].deploymentBlock);
        this.anchor = null;
        this.resets++;
      }
    }
    const emitters = historyEmitters(this.manifest, this.chain);
    for (let page = 0; page < maxPages && this.cursor <= head; page++) {
      const pageEnd = this.cursor + LOG_PAGE_BLOCKS - 1n;
      const end = pageEnd < head ? pageEnd : head;
      const endBlock = await this.client.getBlock({ blockNumber: end });
      if (!endBlock.hash) throw new Error("History block is not included");
      const logs = await this.client.getLogs({
        address: emitters.map((e) => e.address),
        fromBlock: this.cursor,
        toBlock: end,
      });
      const hashes = new Map<bigint, Hash>([[end, endBlock.hash]]);
      const decoded: HistoryEvent[] = [];
      for (const log of logs) {
        if (
          log.removed ||
          log.blockNumber === null ||
          !log.blockHash ||
          !log.transactionHash ||
          log.logIndex === null
        )
          continue;
        if (log.blockNumber < this.cursor || log.blockNumber > end)
          throw new Error("RPC returned an out-of-range log");
        const emitter = emitters.find(
          (e) => e.address.toLowerCase() === log.address.toLowerCase(),
        );
        if (!emitter) continue;
        let event;
        try {
          event = decodeEventLog({
            abi: emitter.abi,
            data: log.data,
            topics: log.topics,
            strict: true,
          });
        } catch {
          continue;
        }
        if (
          !event.eventName ||
          !emitter.events.includes(event.eventName) ||
          !event.args ||
          Array.isArray(event.args)
        )
          continue;
        if (!hashes.has(log.blockNumber)) {
          const block = await this.client.getBlock({
            blockNumber: log.blockNumber,
          });
          if (!block.hash) throw new Error("History log block is missing");
          hashes.set(log.blockNumber, block.hash);
        }
        if (
          hashes.get(log.blockNumber)!.toLowerCase() !==
          log.blockHash.toLowerCase()
        )
          throw new Error("Noncanonical history log; retrying the page");
        const included = log as HistoryEvent["log"];
        decoded.push({
          chain: this.chain,
          chainId: expectedChain,
          event: event.eventName,
          args: event.args as unknown as Record<string, unknown>,
          identity: logIdentity(expectedChain, included),
          log: included,
        });
      }
      // Check page ancestry again after reading logs, before committing the page.
      if (
        (
          await this.client.getBlock({ blockNumber: end })
        ).hash?.toLowerCase() !== endBlock.hash.toLowerCase()
      )
        throw new Error("History changed during the scan; retrying the page");
      if (
        this.events.size +
          decoded.filter((e) => !this.events.has(e.identity)).length >
        50_000
      )
        throw new Error(
          "Browser history limit reached. Use the observer export for older deployments.",
        );
      for (const event of decoded) this.events.set(event.identity, event);
      this.cursor = end + 1n;
      this.anchor = { number: end, hash: endBlock.hash };
    }
    const local = this.manifest.environment === "local";
    const finalityHead = async (blockTag: "safe" | "finalized") => {
      try {
        return (await this.client.getBlock({ blockTag })).number;
      } catch {
        return null;
      }
    };
    const [safe, finalized] = local
      ? [null, null]
      : await Promise.all([finalityHead("safe"), finalityHead("finalized")]);
    return {
      events: [...this.events.values()],
      head,
      nextBlock: this.cursor,
      complete: this.cursor > head,
      safe,
      finalized,
      resets: this.resets,
    };
  }
}
export function eventFinality(
  event: HistoryEvent,
  snapshot: HistorySnapshot,
  local: boolean,
): Finality {
  if (local) return "local";
  if (
    snapshot.finalized !== null &&
    event.log.blockNumber <= snapshot.finalized
  )
    return "finalized";
  if (snapshot.safe !== null && event.log.blockNumber <= snapshot.safe)
    return "safe";
  return "included";
}

export const resultLabels = [
  "Applied",
  "Head not eligible",
  "No executable liquidity",
  "Below fair quantum",
  "Settlement paused",
  "Below minimum price",
] as const;
const eq = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
const num = (value: unknown) =>
  typeof value === "bigint"
    ? value
    : typeof value === "number"
      ? BigInt(value)
      : -1n;
export interface CommandTrace {
  id: string;
  epoch: bigint;
  queue?: HistoryEvent;
  liquidity?: HistoryEvent;
  dispatches: HistoryEvent[];
  results: HistoryEvent[];
  fills: HistoryEvent[];
  claims: HistoryEvent[];
  exactFacts: boolean;
  issues: string[];
  state: string;
}
export function correlateCommands(events: HistoryEvent[]): CommandTrace[] {
  const unique = [...new Map(events.map((e) => [e.identity, e])).values()];
  const byIdentity = new Map(unique.map((e) => [e.identity.toLowerCase(), e]));
  const commandEvents = unique.filter((e) =>
    ["CallbackDispatched", "CommandResultV2", "CohortFulfilled"].includes(
      e.event,
    ),
  );
  const ids = [
    ...new Set(
      commandEvents.map((e) => String(e.args.commandId).toLowerCase()),
    ),
  ];
  return ids.map((id) => {
    const matches = (name: string) =>
      unique
        .filter((e) => e.event === name && eq(e.args.commandId, id))
        .sort((a, b) =>
          a.log.blockNumber === b.log.blockNumber
            ? a.log.logIndex - b.log.logIndex
            : a.log.blockNumber < b.log.blockNumber
              ? -1
              : 1,
        );
    const dispatches = matches("CallbackDispatched");
    const results = matches("CommandResultV2");
    const fills = matches("CohortFulfilled");
    const d = dispatches[0];
    const epoch = num((d ?? results[0] ?? fills[0]).args.epoch);
    const queue = d
      ? byIdentity.get(String(d.args.queueLogId).toLowerCase())
      : undefined;
    const liquidity = d
      ? byIdentity.get(String(d.args.liquidityLogId).toLowerCase())
      : undefined;
    const exactFacts = !!(
      d &&
      queue?.event === "QueueSnapshotV2" &&
      liquidity?.event === "LiquiditySnapshotV2" &&
      eq(queue.args.seq, d.args.queueSeq) &&
      eq(liquidity.args.seq, d.args.liquiditySeq) &&
      eq(queue.args.headEpoch, epoch) &&
      eq(queue.args.target, liquidity.args.target) &&
      eq(queue.args.asset, liquidity.args.asset)
    );
    const issues: string[] = [];
    if (d && queue && liquidity && !exactFacts)
      issues.push(
        "Origin facts do not match the dispatched sequences and cohort.",
      );
    if (fills.length > 1)
      issues.push("Multiple economic fills use the same command ID.");
    const first = results.find((e) => e.args.duplicate === false) ?? results[0];
    for (const fill of fills) {
      if (!eq(fill.args.epoch, epoch))
        issues.push("Economic fill cohort differs from dispatch.");
      if (
        num(fill.args.filledShares) <= 0n ||
        num(fill.args.receivedAssets) <= 0n ||
        (d && num(fill.args.filledShares) > num(d.args.maxShares))
      )
        issues.push(
          "Economic fill exceeds the dispatched cap or has zero proceeds.",
        );
    }
    for (const r of results) {
      if (num(r.args.result) < 0n || num(r.args.result) > 5n)
        issues.push("Unknown result code.");
      if (!eq(r.args.epoch, epoch))
        issues.push("Result cohort differs from dispatch.");
      if (
        num(r.args.result) === 0n &&
        (!fills[0] ||
          !eq(fills[0].args.filledShares, r.args.filledShares) ||
          !eq(fills[0].args.receivedAssets, r.args.receivedAssets))
      )
        issues.push("Applied acknowledgment lacks its matching economic fill.");
      if (
        num(r.args.result) !== 0n &&
        (fills.length ||
          num(r.args.filledShares) !== 0n ||
          num(r.args.receivedAssets) !== 0n)
      )
        issues.push("No-op acknowledgment conflicts with economic amounts.");
      if (
        first &&
        [
          "result",
          "filledShares",
          "receivedAssets",
          "queueSeqAfter",
          "liquiditySeqAfter",
        ].some((k) => !eq(first.args[k], r.args[k]))
      )
        issues.push("Duplicate acknowledgments disagree.");
    }
    for (const retry of dispatches)
      if (
        d &&
        [
          "epoch",
          "queueSeq",
          "liquiditySeq",
          "maxShares",
          "queueLogId",
          "liquidityLogId",
        ].some((k) => !eq(d.args[k], retry.args[k]))
      )
        issues.push("Retry changed the economic payload.");
    const result = results[0];
    const state = issues.length
      ? "Evidence mismatch"
      : fills.length
        ? result
          ? "Assets reserved"
          : "Assets reserved · ACK not observed"
        : result
          ? (resultLabels[Number(num(result.args.result))] ?? "Unknown result")
          : "Callback pending";
    return {
      id,
      epoch,
      queue,
      liquidity,
      dispatches,
      results,
      fills,
      claims: unique.filter(
        (e) => e.event === "AssetsClaimed" && eq(e.args.epoch, epoch),
      ),
      exactFacts,
      issues: [...new Set(issues)],
      state,
    };
  });
}
