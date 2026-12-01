import { keccak256 } from "viem";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import {
  anvil,
  artifact,
  deploy,
  localAccounts,
  send,
  client,
  wallet,
} from "./local";
import { stringify } from "../packages/shared/src/units";
import { loadGasPolicy } from "./gas-policy";
const [owner, alice, bob] = await localAccounts();
const gasPolicy = await loadGasPolicy();
const system = "0x8888888888888888888888888888888888888888";
const localSystem = await deploy("LocalSystem", [], owner);
await anvil("anvil_setCode", [
  system,
  // Read deployed runtime so immutable provider gas values are preserved.
  (await client.getCode({ address: localSystem.address }))!,
]);
const asset = await deploy("MockAsset", [], owner);
const pool = await deploy("CreditPoolFixture", [asset.address, owner], owner);
const source = await deploy(
  "LegacyVault4626Fixture",
  [asset.address, pool.address],
  owner,
);
const queue = await deploy(
  "ExitPulseQueue4626",
  [source.address, 10n ** 27n, 1000_000_000n],
  owner,
);
const signal = await deploy(
  "LiquiditySignalAdapter",
  [queue.address, source.address],
  owner,
);
await send(
  "CreditPoolFixture",
  pool.address,
  "configure",
  [source.address, signal.address],
  owner,
);
await send(
  "LegacyVault4626Fixture",
  source.address,
  "configureSignal",
  [signal.address],
  owner,
);
const proxy = await deploy("LocalProxy", [], owner);
const engine = await deploy(
  "ExitPulseReactive",
  [
    84532n,
    queue.address,
    signal.address,
    asset.address,
    1000_000_000n,
    BigInt(gasPolicy.callbackGas),
  ],
  owner,
);
const executor = await deploy(
  "SettlementExecutor",
  [proxy.address, engine.address, queue.address, signal.address],
  owner,
);
await send(
  "ExitPulseQueue4626",
  queue.address,
  "configure",
  [executor.address, signal.address],
  owner,
);
await send(
  "ExitPulseReactive",
  engine.address,
  "activate",
  [executor.address],
  owner,
);
// Disposable native test balances only. This local provider model does not bill real fees.
for (const [provider, recipient, reserve] of [
  [system, engine.address, 10n ** 17n],
  [proxy.address, executor.address, 10n ** 15n],
] as const) {
  const hash = await wallet.writeContract({
    address: provider,
    abi: (await artifact("LocalSystem")).abi,
    functionName: "depositTo",
    args: [recipient],
    value: reserve,
    account: owner,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error("Local provider reserve funding reverted");
}
for (const [user, quantity] of [
  [alice, 60_000_000n],
  [bob, 40_000_000n],
] as const) {
  await send("MockAsset", asset.address, "mint", [user, quantity], owner);
  await send(
    "MockAsset",
    asset.address,
    "approve",
    [source.address, quantity],
    user,
  );
  await send(
    "LegacyVault4626Fixture",
    source.address,
    "deposit",
    [quantity, user],
    user,
  );
}
await send("CreditPoolFixture", pool.address, "borrow", [100_000_000n], owner);
const deployedContracts = {
  asset: asset.address,
  pool: pool.address,
  sourceVault: source.address,
  target: queue.address,
  signalAdapter: signal.address,
  callbackProxy: proxy.address,
  engine: engine.address,
  executor: executor.address,
};
const codeHashes = Object.fromEntries(
  await Promise.all(
    Object.entries(deployedContracts).map(async ([name, address]) => [
      name,
      keccak256((await client.getCode({ address }))!),
    ]),
  ),
);
const manifest = {
  schemaVersion: 2,
  deploymentId: `local-${queue.address.slice(2, 10)}`,
  mode: "LEGACY_4626",
  environment: "local",
  base: {
    chainId: 84532,
    asset: asset.address,
    sourceVault: source.address,
    pool: pool.address,
    target: queue.address,
    signalAdapter: signal.address,
    executor: executor.address,
    callbackProxy: proxy.address,
    deploymentBlock: queue.receipt.blockNumber.toString(),
  },
  lasna: {
    chainId: 84532,
    system,
    engine: engine.address,
    deploymentBlock: engine.receipt.blockNumber.toString(),
  },
  parameters: {
    assetDecimals: 6,
    shareDecimals: 6,
    requestLotShares: "1000000",
    minAssetPerShareRay: (10n ** 27n).toString(),
    maxSharesPerCallback: "1000000000",
  },
  localTransport:
    "Single Anvil EVM with explicit log delivery and proxy injection. Not a real Lasna deployment.",
  callbackGasBudget: gasPolicy.callbackGas,
  gasPolicyEvidence: gasPolicy.evidenceDirectory,
  localActors: { owner, alice, bob },
  dependencies: JSON.parse(
    await readFile("contracts/dependencies.lock.json", "utf8"),
  ),
  evidence: {
    codeHashes,
    deploymentTransactions: [
      asset,
      pool,
      source,
      queue,
      signal,
      proxy,
      engine,
      executor,
    ].map((d) => d.receipt.transactionHash),
  },
};
await mkdir("deployments", { recursive: true });
await mkdir("apps/web/public", { recursive: true });
await writeFile("deployments/local.json", stringify(manifest) + "\n");
await writeFile("apps/web/public/deployment.json", stringify(manifest) + "\n");
console.log(
  `Deployed local legacy fixture. Alice: ${alice} (60 shares); Bob: ${bob} (40 shares).\nManifest: deployments/local.json\nTransport: local single-EVM emulation, not Lasna.`,
);
