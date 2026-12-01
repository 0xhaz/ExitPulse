import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { createPublicClient, http } from "viem";
import { deploymentSchema } from "../packages/shared/src/manifest";
import {
  HistoryReader,
  correlateCommands,
} from "../packages/shared/src/history";
import type { HistoryEvent } from "../packages/shared/src/history";
import { stringify } from "../packages/shared/src/units";
import type { Trial } from "../packages/shared/src/evidence";
import { readFunding } from "../packages/shared/src/funding";
const args = process.argv.slice(2);
function option(name: string, fallback?: string) {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
}
const manifestPath = option("--deployment");
if (!manifestPath)
  throw new Error(
    "Usage: pnpm observe -- --deployment deployments/local.json [--seconds 30] [--interval-ms 500]",
  );
const deployment = deploymentSchema.parse(
  JSON.parse(await readFile(manifestPath, "utf8")),
);
const local = deployment.environment === "local";
const seconds = Number(option("--seconds", "30"));
const interval = Number(option("--interval-ms", "500"));
if (
  !Number.isFinite(seconds) ||
  seconds < 1 ||
  seconds > 86400 ||
  !Number.isFinite(interval) ||
  interval < 100
)
  throw new Error("Invalid observer duration or cadence");
const base = createPublicClient({
  transport: http(
    process.env.BASE_SEPOLIA_RPC_URL ||
      (local ? "http://127.0.0.1:8545" : "https://sepolia.base.org"),
    { timeout: 5000, retryCount: 0 },
  ),
});
const lasna =
  local && deployment.lasna.chainId === deployment.base.chainId
    ? base
    : createPublicClient({
        transport: http(
          process.env.LASNA_RPC_URL || "https://lasna-rpc.rnk.dev/",
          { timeout: 5000, retryCount: 0 },
        ),
      });
if (
  (await base.getChainId()) !== deployment.base.chainId ||
  (await lasna.getChainId()) !== deployment.lasna.chainId
)
  throw new Error("Observer RPC/manifest chain mismatch");
const runId = `${local ? "local" : "reactive"}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const directory = `evidence/${runId}`;
await mkdir(`${directory}/receipts`, { recursive: true });
async function saveFunding(phase: "before" | "after") {
  const checkedAt = new Date().toISOString();
  const results = await Promise.allSettled([
    readFunding(base, deployment, "base"),
    readFunding(lasna, deployment, "lasna"),
  ]);
  await writeFile(
    `${directory}/funding-${phase}.json`,
    stringify({
      checkedAt,
      feeAttribution:
        "Provider accounting snapshots are not per-command billing invoices.",
      base:
        results[0].status === "fulfilled"
          ? results[0].value
          : { status: "unavailable" },
      lasna:
        results[1].status === "fulfilled"
          ? results[1].value
          : { status: "unavailable" },
    }) + "\n",
  );
}
await saveFunding("before");
await writeFile(
  `${directory}/manifest.json`,
  stringify({
    runId,
    deployment,
    observerRegion: process.env.OBSERVER_REGION ?? "unspecified",
    intervalMs: interval,
    seconds,
    clock: "process.hrtime.bigint(); UTC wall clock for diagnostics only",
    transport: local
      ? "Local transport emulation. Not a Lasna benchmark."
      : "Independent Base/Lasna HTTP polling",
    predeclaredTrialCampaign: false,
  }) + "\n",
);
const streams = await Promise.all(
  (["base", "lasna"] as const).map(async (chain) => {
    const client = chain === "base" ? base : lasna;
    return {
      chain,
      client,
      reader: new HistoryReader(deployment, chain, client),
      initialHead: await client.getBlockNumber(),
    };
  }),
);
interface Observation extends HistoryEvent {
  observedMonoNs: string;
  wallTime: string;
  backfill: boolean;
}
const observations: Observation[] = [];
const seen = new Set<string>();
let stop = false;
process.on("SIGINT", () => {
  stop = true;
});
process.on("SIGTERM", () => {
  stop = true;
});
async function recordError(chain: string, message: string) {
  await appendFile(
    `${directory}/errors.jsonl`,
    JSON.stringify({
      chain,
      wallTime: new Date().toISOString(),
      error: message.split("\n")[0],
    }) + "\n",
  );
}
const start = process.hrtime.bigint();
console.log(
  `Read-only observer: ${directory} (${seconds}s). No settlement signer.`,
);
while (
  !stop &&
  process.hrtime.bigint() - start < BigInt(Math.round(seconds * 1e9))
) {
  await Promise.all(
    streams.map(async (s) => {
      try {
        const snapshot = await s.reader.scan();
        const now = process.hrtime.bigint().toString();
        for (const event of snapshot.events) {
          if (seen.has(event.identity)) continue;
          const o: Observation = {
            ...event,
            observedMonoNs: now,
            wallTime: new Date().toISOString(),
            backfill: event.log.blockNumber <= s.initialHead,
          };
          observations.push(o);
          seen.add(o.identity);
          await appendFile(
            `${directory}/observations.jsonl`,
            stringify(o).replace(/\n/g, "") + "\n",
          );
        }
      } catch (e) {
        await recordError(s.chain, (e as Error).message);
      }
    }),
  );
  if (!stop) await setTimeout(interval);
}

// Preserve orphaned observations in the journal, but exclude them and unknown
// canonicality from the command view and any timing summaries.
const canonicality: { identity: string; canonical: boolean | null }[] = [];
const accepted = new Set<string>();
const blocks = new Map<string, Promise<`0x${string}` | null>>();
const receipts = new Set<string>();
for (const o of observations) {
  const client = o.chain === "base" ? base : lasna;
  try {
    const key = `${o.chain}:${o.log.blockNumber}`;
    if (!blocks.has(key))
      blocks.set(
        key,
        client.getBlock({ blockNumber: o.log.blockNumber }).then((b) => b.hash),
      );
    const canonical = (await blocks.get(key)) === o.log.blockHash;
    canonicality.push({ identity: o.identity, canonical });
    if (!canonical) continue;
    const receiptKey = `${o.chain}:${o.log.transactionHash}`;
    if (!receipts.has(receiptKey)) {
      const receipt = await client.getTransactionReceipt({
        hash: o.log.transactionHash,
      });
      if (receipt.status !== "success" || receipt.blockHash !== o.log.blockHash)
        throw new Error("Receipt reverted or changed canonical block");
      await writeFile(
        `${directory}/receipts/${o.log.transactionHash}.json`,
        stringify(receipt) + "\n",
      );
      receipts.add(receiptKey);
    }
    accepted.add(o.identity);
  } catch (e) {
    const existing = canonicality.find((c) => c.identity === o.identity);
    if (existing) existing.canonical = null;
    else canonicality.push({ identity: o.identity, canonical: null });
    await recordError(o.chain, (e as Error).message);
  }
}
const current = observations.filter((o) => accepted.has(o.identity));
const byIdentity = new Map(current.map((o) => [o.identity, o]));
const commands = correlateCommands(current);
const trials: Trial[] = commands.map((c) => {
  const dispatch = c.dispatches[0] && byIdentity.get(c.dispatches[0].identity);
  const q = c.queue && byIdentity.get(c.queue.identity);
  const l = c.liquidity && byIdentity.get(c.liquidity.identity);
  const fill = c.fills[0] && byIdentity.get(c.fills[0].identity);
  const historical = !!(
    dispatch?.backfill ||
    q?.backfill ||
    l?.backfill ||
    fill?.backfill
  );
  const eligible =
    c.exactFacts && q && l
      ? BigInt(q.observedMonoNs) > BigInt(l.observedMonoNs)
        ? q.observedMonoNs
        : l.observedMonoNs
      : null;
  const measured =
    !historical && !c.issues.length && !!dispatch && !!fill && c.exactFacts;
  return {
    runId,
    trialId: c.id,
    mode: local ? "local" : "reactive",
    status: measured ? "applied" : "not_run",
    warmup: false,
    commandId: c.id as `0x${string}`,
    eligibleObservedMonoNs: measured ? eligible : null,
    dispatchObservedMonoNs: measured ? dispatch.observedMonoNs : null,
    fundedObservedMonoNs: measured ? fill.observedMonoNs : null,
    filledShares: fill ? String(fill.args.filledShares) : null,
    receivedAssets: fill ? String(fill.args.receivedAssets) : null,
    attempts: c.dispatches.length,
    billedLReactWei: null,
    billedBaseEthWei: null,
    error: historical
      ? "Historical backfill is not a timing trial."
      : c.issues.length
        ? c.issues.join(" ")
        : !measured
          ? "No complete exact-fact economic outcome observed; capture is not a predeclared timeout trial."
          : null,
  };
});
await Promise.all([
  writeFile(
    `${directory}/trials.jsonl`,
    trials.map((t) => JSON.stringify(t)).join("\n") + "\n",
  ),
  writeFile(`${directory}/commands.json`, stringify(commands) + "\n"),
  writeFile(`${directory}/canonicality.json`, stringify(canonicality) + "\n"),
  saveFunding("after"),
]);
console.log(
  `Captured ${observations.length} events and ${trials.length} command records. Run pnpm benchmark:summarize -- ${directory}`,
);
