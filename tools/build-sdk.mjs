import { build } from "vite";
import { spawnSync } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const sdk = resolve(root, "packages/sdk");
await build({
  configFile: false,
  root: sdk,
  build: {
    target: "es2022",
    lib: {
      entry: resolve(sdk, "src/index.ts"),
      formats: ["es"],
      fileName: () => "index.js",
    },
    rollupOptions: { external: ["viem", "zod"] },
    minify: false,
  },
});
const result = spawnSync(
  resolve(root, "node_modules/.bin/tsc"),
  ["-p", resolve(sdk, "tsconfig.build.json")],
  { cwd: root, stdio: "inherit" },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
await cp(resolve(sdk, ".types/sdk/src"), resolve(sdk, "dist"), {
  recursive: true,
});
await rm(resolve(sdk, ".types"), { recursive: true, force: true });
const downloads = resolve(root, "apps/web/public/downloads");
await mkdir(downloads, { recursive: true });
await cp(resolve(sdk, "README.md"), resolve(downloads, "sdk-guide.md"));
await cp(
  resolve(sdk, "examples/browser.ts"),
  resolve(downloads, "browser-example.ts"),
);
console.log(
  "Built @exitpulse/sdk with standalone JavaScript and TypeScript declarations.",
);
