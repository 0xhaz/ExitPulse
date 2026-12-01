import {
  decodeEventLog,
  encodeFunctionData,
  erc20Abi,
  erc4626Abi,
  isAddress,
} from "viem";
import type { Abi, Address, Hash, Hex } from "viem";
import { deploymentSchema } from "../../shared/src/manifest";
import { parseRequest } from "../../shared/src/units";
import { ExitPulseQueue4626Abi as queueAbi } from "../../shared/src/abi/ExitPulseQueue4626";
import { LiquiditySignalAdapterAbi as signalAbi } from "../../shared/src/abi/LiquiditySignalAdapter";
import { SettlementExecutorAbi as executorAbi } from "../../shared/src/abi/SettlementExecutor";

export const SDK_VERSION = "0.1.0";
export interface ExitPulseDeployment {
  schemaVersion: 2;
  deploymentId: string;
  mode: "LEGACY_4626";
  environment: "local" | "testnet";
  base: {
    chainId: 84532;
    asset: Address;
    sourceVault: Address;
    pool: Address;
    target: Address;
    signalAdapter: Address;
    executor: Address;
    callbackProxy: Address;
    deploymentBlock: string;
  };
  lasna: {
    chainId: number;
    system: Address;
    engine: Address;
    deploymentBlock: string;
  };
  parameters: {
    assetDecimals: number;
    shareDecimals: number;
    requestLotShares: string;
    minAssetPerShareRay: string;
    maxSharesPerCallback: string;
  };
}
export interface ExitPulseReadClient {
  getChainId(): Promise<number>;
  getBlock(
    args: { blockTag: "latest" } | { blockNumber: bigint },
  ): Promise<{ number: bigint | null; hash: Hash | null }>;
  getCode(args: {
    address: Address;
    blockNumber: bigint;
  }): Promise<Hex | undefined>;
  readContract(args: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    blockNumber?: bigint;
  }): Promise<unknown>;
  call(args: {
    account: Address;
    to: Address;
    data: Hex;
    value: bigint;
  }): Promise<unknown>;
}
/** A simulated call, not a signed transaction or a guarantee of inclusion. */
export interface PreparedExitPulseTransaction {
  account: Address;
  to: Address;
  data: Hex;
  value: 0n;
  chainId: 84532;
}
export interface ExitPulseAccount {
  controller: Address;
  shares: bigint;
  allowance: bigint;
}
export interface ExitPulsePosition {
  epoch: bigint;
  controller: Address;
  requestedShares: bigint;
  pendingShares: bigint;
  claimableAssets: bigint;
  paidAssets: bigint;
}
export interface ExitPulseQueueState {
  headEpoch: bigint;
  escrowShares: bigint;
  reservedAssets: bigint;
  executableShares: bigint;
  requestsPaused: boolean;
  settlementPaused: boolean;
}
export interface DeploymentVerification {
  deploymentId: string;
  chainId: 84532;
  blockNumber: bigint;
  blockHash: Hash;
  sourceVault: Address;
  queue: Address;
}

export interface ExitPulseRequestReceipt {
  status: "success" | "reverted";
  logs: readonly { address: Address; topics: readonly Hex[]; data: Hex }[];
}

function address(value: string): Address {
  if (!isAddress(value, { strict: false }) || /^0x0{40}$/i.test(value))
    throw new Error("Use a valid nonzero address.");
  return value as Address;
}
function uint(value: bigint, positive = false): bigint {
  if (
    typeof value !== "bigint" ||
    value < (positive ? 1n : 0n) ||
    value >= 2n ** 256n
  )
    throw new Error("Use a valid uint256 amount as bigint.");
  return value;
}
function same(actual: unknown, expected: string) {
  if (
    typeof actual !== "string" ||
    actual.toLowerCase() !== expected.toLowerCase()
  )
    throw new Error(
      "Deployment relationship mismatch. No transaction prepared.",
    );
}
function asUint(value: unknown): bigint {
  if (typeof value !== "bigint") throw new Error("Invalid contract response.");
  return uint(value);
}

/** Supports the current Base Sepolia legacy manifest. Does not register vaults. */
export function createExitPulseSdk(options: {
  deployment: unknown;
  publicClient: ExitPulseReadClient;
}) {
  const parsed = deploymentSchema.parse(options.deployment);
  const deployment = Object.freeze({
    ...parsed,
    base: Object.freeze({ ...parsed.base }),
    lasna: Object.freeze({ ...parsed.lasna }),
    parameters: Object.freeze({ ...parsed.parameters }),
  }) as ExitPulseDeployment;
  const b = deployment.base;
  const client = options.publicClient;
  if (deployment.environment === "testnet") {
    same(b.callbackProxy, "0x476F44b11F5C942c58f4c8E3d0300E5710743585");
    same(deployment.lasna.system, "0x8888888888888888888888888888888888888888");
  }
  async function checkChain(): Promise<void> {
    if ((await client.getChainId()) !== b.chainId)
      throw new Error(
        "RPC chain mismatch. This SDK requires Base Sepolia (84532).",
      );
  }
  const read = (
    target: Address,
    abi: Abi,
    name: string,
    args: readonly unknown[] = [],
    blockNumber?: bigint,
  ) =>
    client.readContract({
      address: target,
      abi,
      functionName: name,
      args,
      blockNumber,
    });

  async function verifyDeployment(): Promise<DeploymentVerification> {
    await checkChain();
    const block = await client.getBlock({ blockTag: "latest" });
    if (block.number === null || !block.hash)
      throw new Error("No included verification block.");
    const code = await Promise.all(
      [
        b.asset,
        b.sourceVault,
        b.target,
        b.signalAdapter,
        b.executor,
        b.callbackProxy,
      ].map((target) =>
        client.getCode({ address: target, blockNumber: block.number! }),
      ),
    );
    if (code.some((value) => !value || value === "0x"))
      throw new Error(
        "Deployment bytecode is missing. No transaction prepared.",
      );
    const checks: [Address, Abi, string, string][] = [
      [b.sourceVault, erc4626Abi, "asset", b.asset],
      [b.target, queueAbi, "underlyingVault", b.sourceVault],
      [b.target, queueAbi, "asset", b.asset],
      [b.target, queueAbi, "executor", b.executor],
      [b.target, queueAbi, "signal", b.signalAdapter],
      [b.signalAdapter, signalAbi, "target", b.target],
      [b.signalAdapter, signalAbi, "source", b.sourceVault],
      [b.signalAdapter, signalAbi, "asset", b.asset],
      [b.executor, executorAbi, "target", b.target],
      [b.executor, executorAbi, "signal", b.signalAdapter],
      [b.executor, executorAbi, "_SERVICE_PROVIDER", b.callbackProxy],
      [b.executor, executorAbi, "_CALLBACK_SENDER", deployment.lasna.engine],
    ];
    const identities = await Promise.all(
      checks.map(([target, abi, name]) =>
        read(target, abi, name, [], block.number!),
      ),
    );
    identities.forEach((actual, index) => same(actual, checks[index][3]));
    const params: [Address, Abi, string, readonly unknown[], bigint][] = [
      [
        b.sourceVault,
        erc20Abi,
        "decimals",
        [],
        BigInt(deployment.parameters.shareDecimals),
      ],
      [
        b.asset,
        erc20Abi,
        "decimals",
        [],
        BigInt(deployment.parameters.assetDecimals),
      ],
      [
        b.target,
        queueAbi,
        "shareDecimals",
        [],
        BigInt(deployment.parameters.shareDecimals),
      ],
      [
        b.target,
        queueAbi,
        "assetDecimals",
        [],
        BigInt(deployment.parameters.assetDecimals),
      ],
      [
        b.target,
        queueAbi,
        "requestLot",
        [],
        BigInt(deployment.parameters.requestLotShares),
      ],
      [
        b.target,
        queueAbi,
        "minAssetPerShareRay",
        [0],
        BigInt(deployment.parameters.minAssetPerShareRay),
      ],
      [
        b.target,
        queueAbi,
        "maxSharesPerCallback",
        [],
        BigInt(deployment.parameters.maxSharesPerCallback),
      ],
    ];
    const values = await Promise.all(
      params.map(([target, abi, name, args]) =>
        read(target, abi, name, args, block.number!),
      ),
    );
    values.forEach((actual, index) => {
      if (
        (typeof actual !== "number" && typeof actual !== "bigint") ||
        BigInt(actual) !== params[index][4]
      )
        throw new Error(
          "Deployment units or policy mismatch. No transaction prepared.",
        );
    });
    if (
      (await client.getBlock({ blockNumber: block.number })).hash !== block.hash
    )
      throw new Error("Verification block changed. Retry the read.");
    return {
      deploymentId: deployment.deploymentId,
      chainId: b.chainId,
      blockNumber: block.number,
      blockHash: block.hash,
      sourceVault: b.sourceVault,
      queue: b.target,
    };
  }
  async function getAccount(controller: Address): Promise<ExitPulseAccount> {
    address(controller);
    await checkChain();
    const [shares, allowance] = await Promise.all([
      read(b.sourceVault, erc20Abi, "balanceOf", [controller]),
      read(b.sourceVault, erc20Abi, "allowance", [controller, b.target]),
    ]);
    return { controller, shares: asUint(shares), allowance: asUint(allowance) };
  }
  async function getPosition(
    controller: Address,
    epoch: bigint,
  ): Promise<ExitPulsePosition> {
    address(controller);
    uint(epoch, true);
    await checkChain();
    const values = await Promise.all(
      ["requestedShares", "pendingShares", "claimableAssets", "paidAssets"].map(
        (name) => read(b.target, queueAbi, name, [epoch, controller]),
      ),
    );
    return {
      epoch,
      controller,
      requestedShares: asUint(values[0]),
      pendingShares: asUint(values[1]),
      claimableAssets: asUint(values[2]),
      paidAssets: asUint(values[3]),
    };
  }
  async function getQueueState(): Promise<ExitPulseQueueState> {
    await checkChain();
    const [head, escrow, reserved, capacity, requestsPaused, settlementPaused] =
      await Promise.all([
        read(b.target, queueAbi, "headEpoch"),
        read(b.target, queueAbi, "trackedEscrowShares"),
        read(b.target, queueAbi, "reservedAssets"),
        read(b.signalAdapter, signalAbi, "maxExecutableShares"),
        read(b.target, queueAbi, "requestsPaused"),
        read(b.target, queueAbi, "settlementPaused"),
      ]);
    if (
      typeof requestsPaused !== "boolean" ||
      typeof settlementPaused !== "boolean"
    )
      throw new Error("Invalid pause state.");
    return {
      headEpoch: asUint(head),
      escrowShares: asUint(escrow),
      reservedAssets: asUint(reserved),
      executableShares: asUint(capacity),
      requestsPaused,
      settlementPaused,
    };
  }
  function getRequestEpoch(
    receipt: ExitPulseRequestReceipt,
    controller: Address,
  ): bigint {
    address(controller);
    if (receipt.status !== "success")
      throw new Error("The request transaction did not succeed.");
    const epochs: bigint[] = [];
    for (const log of receipt.logs) {
      if (
        log.address.toLowerCase() !== b.target.toLowerCase() ||
        !log.topics.length
      )
        continue;
      let event;
      try {
        event = decodeEventLog({
          abi: queueAbi,
          topics: log.topics as [Hex, ...Hex[]],
          data: log.data,
          strict: true,
        });
      } catch {
        continue;
      }
      if (
        event.eventName === "ExitRequested" &&
        event.args.controller.toLowerCase() === controller.toLowerCase() &&
        event.args.sender.toLowerCase() === controller.toLowerCase() &&
        event.args.shares > 0n
      )
        epochs.push(event.args.epoch);
    }
    if (epochs.length !== 1)
      throw new Error(
        "Expected one matching ExitRequested event from the configured queue.",
      );
    return uint(epochs[0], true);
  }
  function parseShares(value: string, balance: bigint): bigint {
    return parseRequest(
      value,
      deployment.parameters.shareDecimals,
      uint(balance),
    );
  }
  function validateShares(shares: bigint, balance: bigint): void {
    uint(shares, true);
    if (shares % BigInt(deployment.parameters.requestLotShares) !== 0n)
      throw new Error("Requests must use whole-share lots.");
    if (
      shares >
      1_000_000n * 10n ** BigInt(deployment.parameters.shareDecimals)
    )
      throw new Error("Request exceeds the cohort share limit.");
    if (shares > balance)
      throw new Error("Request exceeds the controller's share balance.");
  }
  async function simulate(
    account: Address,
    to: Address,
    data: Hex,
  ): Promise<PreparedExitPulseTransaction> {
    await checkChain();
    await client.call({ account, to, data, value: 0n });
    return { account, to, data, value: 0n, chainId: b.chainId };
  }
  async function prepareApproval(
    controller: Address,
    shares: bigint,
  ): Promise<PreparedExitPulseTransaction> {
    address(controller);
    await verifyDeployment();
    const state = await getAccount(controller);
    validateShares(shares, state.shares);
    return simulate(
      controller,
      b.sourceVault,
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [b.target, shares],
      }),
    );
  }
  async function prepareRequestExit(
    controller: Address,
    shares: bigint,
  ): Promise<PreparedExitPulseTransaction> {
    address(controller);
    await verifyDeployment();
    const state = await getAccount(controller);
    validateShares(shares, state.shares);
    if (state.allowance < shares)
      throw new Error(
        "Confirm the source-share approval before requesting an exit.",
      );
    return simulate(
      controller,
      b.target,
      encodeFunctionData({
        abi: queueAbi,
        functionName: "requestExit",
        args: [shares, controller, 0],
      }),
    );
  }
  async function prepareSeal(
    controller: Address,
    epoch: bigint,
  ): Promise<PreparedExitPulseTransaction> {
    address(controller);
    uint(epoch, true);
    await verifyDeployment();
    return simulate(
      controller,
      b.target,
      encodeFunctionData({
        abi: queueAbi,
        functionName: "sealIfMature",
        args: [epoch],
      }),
    );
  }
  async function prepareClaim(
    controller: Address,
    epoch: bigint,
    options: { assets?: bigint; receiver?: Address } = {},
  ): Promise<PreparedExitPulseTransaction> {
    address(controller);
    uint(epoch, true);
    const receiver = address(options.receiver ?? controller);
    await verifyDeployment();
    const position = await getPosition(controller, epoch);
    if (position.claimableAssets === 0n)
      throw new Error("No assets are currently claimable for this cohort.");
    const assets = uint(options.assets ?? position.claimableAssets, true);
    if (assets > position.claimableAssets)
      throw new Error("Claim exceeds the assets currently available.");
    return simulate(
      controller,
      b.target,
      encodeFunctionData({
        abi: queueAbi,
        functionName: "claimAssets",
        args: [epoch, assets, receiver],
      }),
    );
  }
  return {
    deployment,
    verifyDeployment,
    getAccount,
    getPosition,
    getQueueState,
    getRequestEpoch,
    parseShares,
    prepareApproval,
    prepareRequestExit,
    prepareSeal,
    prepareClaim,
  };
}
export type ExitPulseSdk = ReturnType<typeof createExitPulseSdk>;

/** Links open the app's configured deployment; no vault registration is implied. */
export function getExitPulseLinks(
  appUrl: string,
  commandId?: Hash,
): { app: string; exits: string; sdk: string; trace: string } {
  const base = new URL(appUrl);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password
  )
    throw new Error("Use an HTTP(S) app URL without credentials.");
  if (commandId && !/^0x[0-9a-fA-F]{64}$/.test(commandId))
    throw new Error("Invalid command ID.");
  return {
    app: new URL("/app", base).href,
    exits: new URL("/exits", base).href,
    sdk: new URL("/sdk", base).href,
    trace: new URL(commandId ? `/trace/${commandId}` : "/trace", base).href,
  };
}
