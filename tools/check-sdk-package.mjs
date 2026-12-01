import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = await mkdtemp(resolve(tmpdir(), "exitpulse-sdk-consumer-"));
function run(command, args) {
  const result = spawnSync(command, args, { cwd: directory, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
try {
  const archive = resolve(
    root,
    "apps/web/public/downloads/exitpulse-sdk-0.1.0.tgz",
  );
  await readFile(archive);
  await writeFile(
    resolve(directory, "package.json"),
    JSON.stringify({
      name: "exitpulse-sdk-consumer-test",
      private: true,
      type: "module",
    }),
  );
  run("pnpm", [
    "add",
    "--prefer-offline",
    "--store-dir",
    resolve(root, ".pnpm-store"),
    "--cache-dir",
    resolve(root, ".cache/pnpm"),
    archive,
    "viem@2.58.0",
  ]);
  const declarations = await readFile(
    resolve(directory, "node_modules/@exitpulse/sdk/dist/index.d.ts"),
    "utf8",
  );
  if (
    declarations.includes("@exitpulse/shared") ||
    declarations.includes("../shared")
  )
    throw new Error("SDK declarations leak a private workspace dependency");
  await writeFile(
    resolve(directory, "browser.ts"),
    await readFile(resolve(root, "packages/sdk/examples/browser.ts")),
  );
  await writeFile(
    resolve(directory, "check.ts"),
    `import { createPublicClient, createWalletClient, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import { createExitPulseSdk, getExitPulseLinks } from '@exitpulse/sdk';
const publicClient = createPublicClient({ chain: baseSepolia, transport: http() });
const wallet = createWalletClient({ chain: baseSepolia, transport: http() });
declare const manifest: unknown;
const sdk = createExitPulseSdk({ deployment: manifest, publicClient });
async function prepare() {
 const [controller] = await wallet.getAddresses();
 const account = await sdk.getAccount(controller);
 const shares = sdk.parseShares('10', account.shares);
 const tx = await sdk.prepareApproval(controller, shares);
 await wallet.sendTransaction(tx);
}
getExitPulseLinks('https://example.com');
void prepare;
`,
  );
  run(resolve(root, "node_modules/.bin/tsc"), [
    "--noEmit",
    "--strict",
    "--skipLibCheck",
    "--target",
    "es2022",
    "--module",
    "NodeNext",
    "--moduleResolution",
    "NodeNext",
    "check.ts",
    "browser.ts",
  ]);
  const output = run(process.execPath, [
    "--input-type=module",
    "-e",
    "import { SDK_VERSION, getExitPulseLinks } from '@exitpulse/sdk'; if (SDK_VERSION !== '0.1.0' || getExitPulseLinks('https://example.com').app !== 'https://example.com/app') throw Error('Packaged SDK failed'); console.log('Standalone ESM import and app links passed');",
  ]);
  const result = {
    checkedAt: new Date().toISOString(),
    status: "passed",
    package: "@exitpulse/sdk@0.1.0",
    standaloneInstall: true,
    declarationsTypechecked: true,
    privateWorkspaceDependency: false,
    transactionsSent: 0,
  };
  await mkdir(resolve(root, "evidence/sdk"), { recursive: true });
  await writeFile(
    resolve(root, "evidence/sdk/package-check.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(output);
  console.log("Standalone SDK tarball install and consumer types passed.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
