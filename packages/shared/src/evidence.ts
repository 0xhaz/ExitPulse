import { z } from "zod";
const ns = z
  .string()
  .regex(/^-?\d+$/)
  .nullable();
const units = z.string().regex(/^\d+$/).nullable();
const hash = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .nullable();
export const trialSchema = z.object({
  runId: z.string(),
  trialId: z.string(),
  mode: z.enum([
    "reactive",
    "polling-1s",
    "polling-5s",
    "polling-15s",
    "local",
  ]),
  status: z.enum(["applied", "timeout", "failed", "not_run"]),
  warmup: z.boolean().default(false),
  commandId: hash,
  eligibleObservedMonoNs: ns,
  dispatchObservedMonoNs: ns,
  fundedObservedMonoNs: ns,
  filledShares: units,
  receivedAssets: units,
  attempts: z.number().int().nonnegative(),
  billedLReactWei: units,
  billedBaseEthWei: units,
  error: z.string().nullable(),
});
export type Trial = z.infer<typeof trialSchema>;
function percentile(values: bigint[], p: number): string | null {
  return values.length
    ? values[Math.max(0, Math.ceil(values.length * p) - 1)].toString()
    : null;
}
export function summarizeTrials(input: unknown[]) {
  const all = input.map((t) => trialSchema.parse(t));
  const identities = new Set<string>();
  for (const t of all) {
    const key = `${t.runId}:${t.trialId}`;
    if (identities.has(key)) throw new Error(`Duplicate trial ${key}`);
    identities.add(key);
  }
  const measured = all.filter((t) => !t.warmup && t.status !== "not_run");
  const modes = [...new Set(measured.map((t) => t.mode))];
  return {
    schemaVersion: 2,
    trialCount: all.length,
    warmups: all.filter((t) => t.warmup).length,
    scenarios: modes.map((mode) => {
      const trials = measured.filter((t) => t.mode === mode);
      const seen = new Set<string>();
      let negativeIntervals = 0;
      let duplicateCommands = 0;
      const economic = trials.filter((t) => {
        if (
          t.status !== "applied" ||
          !t.commandId ||
          BigInt(t.filledShares ?? "0") === 0n ||
          BigInt(t.receivedAssets ?? "0") === 0n
        )
          return false;
        if (seen.has(t.commandId)) {
          ++duplicateCommands;
          return false;
        }
        seen.add(t.commandId);
        return true;
      });
      const durations = economic
        .flatMap((t) => {
          // Local EVM observations prove effects, never network latency.
          if (mode === "local") return [];
          if (
            t.eligibleObservedMonoNs === null ||
            t.fundedObservedMonoNs === null
          )
            return [];
          const d =
            BigInt(t.fundedObservedMonoNs) - BigInt(t.eligibleObservedMonoNs);
          if (d < 0n) {
            ++negativeIntervals;
            return [];
          }
          return [d];
        })
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const fees = (key: "billedLReactWei" | "billedBaseEthWei") =>
        economic.length && economic.every((t) => t[key] !== null)
          ? economic.reduce((sum, t) => sum + BigInt(t[key]!), 0n).toString()
          : null;
      return {
        mode,
        measurementBasis:
          mode === "local" ? "local_evm_no_network_timing" : "client_observed",
        trials: trials.length,
        applied: economic.length,
        timeouts: trials.filter((t) => t.status === "timeout").length,
        failures: trials.filter((t) => t.status === "failed").length,
        duplicateCommands,
        negativeIntervals,
        timedSamples: durations.length,
        minNs: durations[0]?.toString() ?? null,
        maxNs: durations.at(-1)?.toString() ?? null,
        p50Ns: percentile(durations, 0.5),
        p90Ns: percentile(durations, 0.9),
        p95Ns: percentile(durations, 0.95),
        p99Ns: percentile(durations, 0.99),
        totalBilledLReactWei: fees("billedLReactWei"),
        totalBilledBaseEthWei: fees("billedBaseEthWei"),
        tailPrecision:
          durations.length < 1000
            ? "Descriptive only; fewer than 1,000 timed samples."
            : "Report observation and sampling limitations.",
      };
    }),
  };
}
