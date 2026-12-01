import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const lock = JSON.parse(
  await readFile(
    new URL("../contracts/dependencies.lock.json", import.meta.url),
    "utf8",
  ),
);
const root = new URL("../", import.meta.url);
process.chdir(fileURLToPath(root));
await mkdir("contracts/lib", { recursive: true });
function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}
for (const dep of lock.dependencies) {
  if (!/^[a-z-]+$/.test(dep.name) || !/^[0-9a-f]{40}$/.test(dep.commit))
    throw new Error("Invalid dependency lock");
  const path = `contracts/lib/${dep.name}`;
  if (!existsSync(path)) {
    git(["clone", "--no-checkout", "--depth", "1", dep.repository, path]);
    git(["-C", path, "fetch", "--depth", "1", "origin", dep.commit]);
    git(["-C", path, "checkout", "--detach", dep.commit]);
  }
  if (git(["-C", path, "rev-parse", "HEAD"]) !== dep.commit)
    throw new Error(
      `${dep.name} differs from pinned commit. Inspect it before replacing.`,
    );
  git(["-C", path, "diff", "--exit-code"]);
  console.log(`${dep.name}: ${dep.commit}`);
}
