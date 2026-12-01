import { readFile, writeFile } from "node:fs/promises";
import { summarizeTrials } from "../packages/shared/src/evidence";
import { stringify } from "../packages/shared/src/units";
const directory = process.argv.slice(2).find((a) => a !== "--");
if (!directory)
  throw new Error("Usage: pnpm benchmark:summarize -- evidence/<run-id>");
const lines = (await readFile(`${directory}/trials.jsonl`, "utf8"))
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const summary = summarizeTrials(lines);
await writeFile(`${directory}/summary.json`, stringify(summary) + "\n");
const rows = summary.scenarios
  .map(
    (s) =>
      `| ${s.mode} | ${s.trials} | ${s.applied} | ${s.timeouts} | ${s.failures} | ${s.p50Ns ?? "Not measured"} | ${s.p95Ns ?? "Not measured"} | ${s.p99Ns ?? "Not measured"} |`,
  )
  .join("\n");
await writeFile(
  `${directory}/report.md`,
  `# ExitPulse observation summary\n\nGenerated from the retained trials. Durations are client-observed nanoseconds. Local transport results do not measure Reactive network latency.\n\n| Mode | Trials | Applied | Timeouts | Failures | p50 ns | p95 ns | p99 ns |\n|---|---:|---:|---:|---:|---:|---:|---:|\n${rows}\n\nWarmups: ${summary.warmups}. See summary.json for duplicate commands, negative intervals, missing fees, and tail precision warnings. Benchmark claims require a predeclared campaign, matched polling deployments, canonicality checks, and the timing/clock details in the run manifest.\n`,
);
console.log(`Wrote ${directory}/summary.json and report.md`);
