import { readFile } from "node:fs/promises";
import { deploymentSchema } from "../packages/shared/src/manifest";
const path = process.argv.slice(2).find((a) => a !== "--");
if (!path) throw new Error("Usage: pnpm deployment:validate -- <manifest>");
const result = deploymentSchema.parse(JSON.parse(await readFile(path, "utf8")));
console.log(
  `Valid schema-v2 manifest: ${result.deploymentId} (${result.environment}). Live code/identity checks also run in the browser before writes.`,
);
