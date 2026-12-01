import { describe, expect, it } from "vitest";
import { summarizeTrials } from "./evidence";
const trial = (id: string) => ({
  runId: "unit-test",
  trialId: id,
  mode: "reactive",
  status: "applied",
  warmup: false,
  commandId: `0x${id.padStart(64, "0")}`,
  eligibleObservedMonoNs: "1000000000",
  dispatchObservedMonoNs: "1100000000",
  fundedObservedMonoNs: "1200000000",
  filledShares: "25",
  receivedAssets: "25",
  attempts: 1,
  billedLReactWei: null,
  billedBaseEthWei: null,
  error: null,
});
describe("evidence summaries", () => {
  it("retains timeouts, excludes warmups, and keeps missing fees null", () => {
    const s = summarizeTrials([
      trial("1"),
      { ...trial("2"), warmup: true },
      { ...trial("3"), status: "timeout", fundedObservedMonoNs: null },
    ]);
    expect(s.warmups).toBe(1);
    expect(s.scenarios[0]).toMatchObject({
      trials: 2,
      applied: 1,
      timeouts: 1,
      p95Ns: "200000000",
      totalBilledLReactWei: null,
    });
  });
  it("does not inflate fills from duplicate acknowledgments or no-ops", () => {
    const s = summarizeTrials([
      trial("1"),
      { ...trial("2"), commandId: trial("1").commandId },
      { ...trial("3"), filledShares: "0", receivedAssets: "0" },
    ]);
    expect(s.scenarios[0]).toMatchObject({ applied: 1, duplicateCommands: 1 });
  });
  it("reports negative observation artifacts without clamping", () => {
    const s = summarizeTrials([
      { ...trial("1"), fundedObservedMonoNs: "900000000" },
    ]);
    expect(s.scenarios[0]).toMatchObject({
      negativeIntervals: 1,
      timedSamples: 0,
      p95Ns: null,
    });
  });
  it("keeps local EVM economic proof out of network latency percentiles", () => {
    const summary = summarizeTrials([{ ...trial("1"), mode: "local" }]);
    expect(summary.scenarios[0]).toMatchObject({
      applied: 1,
      timedSamples: 0,
      p95Ns: null,
      measurementBasis: "local_evm_no_network_timing",
    });
  });
  it("rejects duplicated trial identity", () =>
    expect(() => summarizeTrials([trial("1"), trial("1")])).toThrow(
      "Duplicate trial",
    ));
});
