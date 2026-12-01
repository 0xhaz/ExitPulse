import { readFile, writeFile } from "node:fs/promises";
import { keccak256 } from "viem";
import type { Address } from "viem";
import { deploymentSchema } from "../packages/shared/src/manifest";
import type { Deployment } from "../packages/shared/src/manifest";
import { stringify } from "../packages/shared/src/units";
import { LocalChain } from "./local-chain";

export const SYSTEM = "0x8888888888888888888888888888888888888888" as Address;
export async function installLocalSystem(chain: LocalChain, owner: Address) {
  const deployed = await chain.deploy("LocalSystem", [], owner);
  const code = await chain.client.getCode({ address: deployed.address });
  if (!code || code === "0x") throw new Error("Missing local system runtime");
  // Compiled deployedBytecode has zero immutable placeholders; copy actual runtime.
  await chain.rpc("anvil_setCode", [SYSTEM, code]);
  if ((await chain.read("LocalSystem", SYSTEM, "_extraGas")) !== 100_000n)
    throw new Error("Local system immutable gas configuration was lost");
  await chain.send(
    "LocalSystem",
    SYSTEM,
    "setRecordingDisabled",
    [true],
    owner,
  );
}
export async function deployDualFixture(
  base: LocalChain,
  lasna: LocalChain,
  options: {
    priced?: boolean;
    floor?: bigint;
    callbackGas?: bigint;
    proxy?: Address;
    callbackSender?: Address;
    activate?: boolean;
  } = {},
) {
  const accounts = await base.accounts();
  const [owner, alice, bob] = accounts;
  const [engineOwner] = await lasna.accounts();
  const asset = await base.deploy("MockAsset", [], owner);
  const pool = await base.deploy(
    "CreditPoolFixture",
    [asset.address, owner],
    owner,
  );
  const sourceName = options.priced ? "PricedSource" : "LegacyVault4626Fixture";
  const source = await base.deploy(
    sourceName,
    options.priced ? [asset.address, 0] : [asset.address, pool.address],
    owner,
  );
  const queue = await base.deploy(
    "ExitPulseQueue4626",
    [source.address, options.floor ?? 10n ** 27n, 1_000_000_000n],
    owner,
  );
  const signal = await base.deploy(
    "LiquiditySignalAdapter",
    [queue.address, source.address],
    owner,
  );
  if (!options.priced) {
    await base.send(
      "CreditPoolFixture",
      pool.address,
      "configure",
      [source.address, signal.address],
      owner,
    );
    await base.send(
      sourceName,
      source.address,
      "configureSignal",
      [signal.address],
      owner,
    );
  }
  const proxy =
    options.proxy ?? (await base.deploy("LocalProxy", [], owner)).address;
  const engine = options.callbackSender
    ? null
    : await lasna.deploy(
        "ExitPulseReactive",
        [
          84532n,
          queue.address,
          signal.address,
          asset.address,
          1_000_000_000n,
          options.callbackGas ?? 1_500_000n,
        ],
        engineOwner,
      );
  const engineAddress = options.callbackSender ?? engine!.address;
  const executor = await base.deploy(
    "SettlementExecutor",
    [proxy, engineAddress, queue.address, signal.address],
    owner,
  );
  await base.send(
    "ExitPulseQueue4626",
    queue.address,
    "configure",
    [executor.address, signal.address],
    owner,
  );
  let activation;
  if (engine && options.activate !== false)
    activation = await lasna.send(
      "ExitPulseReactive",
      engine.address,
      "activate",
      [executor.address],
      engineOwner,
    );
  const addresses = {
    asset: asset.address,
    sourceVault: source.address,
    pool: pool.address,
    target: queue.address,
    signalAdapter: signal.address,
    executor: executor.address,
    callbackProxy: proxy,
  };
  const codeHashes = Object.fromEntries(
    await Promise.all(
      Object.entries(addresses).map(async ([name, address]) => [
        name,
        keccak256((await base.client.getCode({ address }))!),
      ]),
    ),
  );
  if (engine)
    codeHashes.engine = keccak256(
      (await lasna.client.getCode({ address: engine.address }))!,
    );
  const manifest = deploymentSchema.parse({
    schemaVersion: 2,
    deploymentId: `dual-${queue.address.slice(2, 10)}`,
    mode: "LEGACY_4626",
    environment: "local",
    base: {
      chainId: 84532,
      ...addresses,
      deploymentBlock: queue.receipt.blockNumber.toString(),
    },
    lasna: {
      chainId: lasna.chainId,
      system: SYSTEM,
      engine: engineAddress,
      deploymentBlock: (engine?.receipt.blockNumber ?? 0n).toString(),
    },
    parameters: {
      assetDecimals: 6,
      shareDecimals: 6,
      requestLotShares: "1000000",
      minAssetPerShareRay: (options.floor ?? 10n ** 27n).toString(),
      maxSharesPerCallback: "1000000000",
      callbackGas: String(options.callbackGas ?? 1_500_000n),
    },
    localActors: { owner, alice, bob, controllers: accounts.slice(1, 9) },
    callbackGasBudget: String(options.callbackGas ?? 1_500_000n),
    localTransport: options.callbackSender
      ? "Single Base fork gas fixture with a recorded remote sender identity; no local reactive engine was deployed."
      : "Two independent Anvil EVMs with explicit subscription-aware log delivery. No real network latency or system billing claim.",
    sourceKind: sourceName,
    dependencies: JSON.parse(
      await readFile("contracts/dependencies.lock.json", "utf8"),
    ),
    evidence: { codeHashes },
  });
  return {
    m: manifest,
    owner,
    engineOwner,
    alice,
    bob,
    controllers: accounts.slice(1, 9),
    sourceName,
    activation,
  };
}
export async function depositShares(
  base: LocalChain,
  m: Deployment,
  sourceName: string,
  owner: Address,
  controller: Address,
  shares: bigint,
) {
  const b = m.base;
  await base.send(
    "MockAsset",
    b.asset as Address,
    "mint",
    [controller, shares],
    owner,
  );
  await base.send(
    "MockAsset",
    b.asset as Address,
    "approve",
    [b.sourceVault, shares],
    controller,
  );
  await base.send(
    sourceName,
    b.sourceVault as Address,
    "deposit",
    [shares, controller],
    controller,
  );
  await base.send(
    sourceName,
    b.sourceVault as Address,
    "approve",
    [b.target, shares],
    controller,
  );
}
export async function saveDualManifest(
  directory: string,
  fixture: Awaited<ReturnType<typeof deployDualFixture>>,
) {
  await writeFile(`${directory}/deployment.json`, stringify(fixture.m) + "\n");
}
