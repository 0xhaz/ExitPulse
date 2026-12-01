import type { Abi, Address, Hash } from "viem";
import type { Deployment } from "./manifest";
import { IProviderAccountingAbi } from "./abi/IProviderAccounting";
import { SettlementExecutorAbi } from "./abi/SettlementExecutor";
import { ExitPulseReactiveAbi } from "./abi/ExitPulseReactive";

export interface FundingClient {
  getChainId(): Promise<number>;
  getBlock(
    args: { blockTag: "latest" } | { blockNumber: bigint },
  ): Promise<{ number: bigint | null; hash: Hash | null; timestamp: bigint }>;
  getCode(args: {
    address: Address;
    blockNumber: bigint;
  }): Promise<`0x${string}` | undefined>;
  getBalance(args: { address: Address; blockNumber: bigint }): Promise<bigint>;
  readContract(args: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    blockNumber: bigint;
  }): Promise<unknown>;
}
export interface ProviderFunding {
  chainId: number;
  recipient: Address;
  provider: Address;
  blockNumber: bigint;
  blockHash: Hash;
  timestamp: bigint;
  nativeBalance: bigint;
  reserve: bigint;
  debt: bigint;
  extraGas: bigint;
  maxChargeGas: bigint;
  gasPriceCoeffPer1000: bigint;
}
export interface EngineFunding extends ProviderFunding {
  activated: boolean;
  suspended: boolean;
  cronEnabled: boolean;
  lastResume: bigint;
  refreshes: bigint;
  requiredQueueSeq: bigint;
  requiredLiquiditySeq: bigint;
  queueSeq: bigint;
  liquiditySeq: bigint;
  inFlight: boolean;
  commandId: string;
  retries: bigint;
}
function uint(value: unknown): bigint {
  if (typeof value === "bigint" && value >= 0n) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return BigInt(value);
  throw new Error("Invalid unsigned funding value");
}
function identity(actual: unknown, expected: string) {
  if (
    typeof actual !== "string" ||
    actual.toLowerCase() !== expected.toLowerCase()
  )
    throw new Error("Funding identity mismatch. Actions disabled.");
}
export async function readFunding(
  client: FundingClient,
  m: Deployment,
  chain: "base",
): Promise<ProviderFunding>;
export async function readFunding(
  client: FundingClient,
  m: Deployment,
  chain: "lasna",
): Promise<EngineFunding>;
export async function readFunding(
  client: FundingClient,
  m: Deployment,
  chain: "base" | "lasna",
): Promise<ProviderFunding | EngineFunding> {
  const expected = m[chain].chainId;
  if ((await client.getChainId()) !== expected)
    throw new Error("Funding RPC chain mismatch. Actions disabled.");
  const block = await client.getBlock({ blockTag: "latest" });
  if (block.number === null || !block.hash)
    throw new Error("Funding block is not included");
  const recipient = (
    chain === "base" ? m.base.executor : m.lasna.engine
  ) as Address;
  const provider = (
    chain === "base" ? m.base.callbackProxy : m.lasna.system
  ) as Address;
  const abi = chain === "base" ? SettlementExecutorAbi : ExitPulseReactiveAbi;
  const read = (
    address: Address,
    contractAbi: Abi,
    functionName: string,
    args?: readonly unknown[],
  ) =>
    client.readContract({
      address,
      abi: contractAbi,
      functionName,
      args,
      blockNumber: block.number!,
    });
  const self = (name: string) => read(recipient, abi, name);
  const accounting = (name: string, args?: readonly unknown[]) =>
    read(provider, IProviderAccountingAbi, name, args);
  const [
    code,
    providerCode,
    service,
    nativeBalance,
    reserve,
    debt,
    extraGas,
    maxChargeGas,
    coefficient,
  ] = await Promise.all([
    client.getCode({ address: recipient, blockNumber: block.number }),
    client.getCode({ address: provider, blockNumber: block.number }),
    self("_SERVICE_PROVIDER"),
    client.getBalance({ address: recipient, blockNumber: block.number }),
    accounting("reserves", [recipient]),
    accounting("debt", [recipient]),
    accounting("_extraGas"),
    accounting("_maxChargeGas"),
    accounting("_gasPriceCoeffPer1000"),
  ]);
  if (!code || code === "0x" || !providerCode || providerCode === "0x")
    throw new Error("Funding recipient or provider bytecode is missing");
  identity(service, provider);
  const base: ProviderFunding = {
    chainId: expected,
    recipient,
    provider,
    blockNumber: block.number,
    blockHash: block.hash,
    timestamp: block.timestamp,
    nativeBalance,
    reserve: uint(reserve),
    debt: uint(debt),
    extraGas: uint(extraGas),
    maxChargeGas: uint(maxChargeGas),
    gasPriceCoeffPer1000: uint(coefficient),
  };
  let result: ProviderFunding | EngineFunding = base;
  if (chain === "base") {
    const [sender, target, signal] = await Promise.all([
      self("_CALLBACK_SENDER"),
      self("target"),
      self("signal"),
    ]);
    identity(sender, m.lasna.engine);
    identity(target, m.base.target);
    identity(signal, m.base.signalAdapter);
  } else {
    const names = [
      "originChainId",
      "target",
      "signal",
      "asset",
      "executor",
      "activated",
      "recoverySuspended",
      "cronEnabled",
      "lastResume",
      "refreshes",
      "requiredQueueSeq",
      "requiredLiquiditySeq",
      "queue",
      "capacity",
      "flight",
    ];
    const [
      origin,
      target,
      signal,
      asset,
      executor,
      activated,
      suspended,
      cron,
      lastResume,
      refreshes,
      requiredQueueSeq,
      requiredLiquiditySeq,
      q,
      l,
      f,
    ] = await Promise.all(names.map(self));
    if (uint(origin) !== BigInt(m.base.chainId))
      throw new Error("Engine origin chain mismatch");
    identity(target, m.base.target);
    identity(signal, m.base.signalAdapter);
    identity(asset, m.base.asset);
    identity(executor, m.base.executor);
    if (
      [activated, suspended, cron].some((v) => typeof v !== "boolean") ||
      !Array.isArray(q) ||
      q.length !== 9 ||
      !Array.isArray(l) ||
      l.length !== 7 ||
      !Array.isArray(f) ||
      f.length !== 8 ||
      typeof f[7] !== "boolean" ||
      typeof f[0] !== "string" ||
      !/^0x[0-9a-fA-F]{64}$/.test(f[0])
    )
      throw new Error("Invalid engine state");
    result = {
      ...base,
      activated: activated as boolean,
      suspended: suspended as boolean,
      cronEnabled: cron as boolean,
      lastResume: uint(lastResume),
      refreshes: uint(refreshes),
      requiredQueueSeq: uint(requiredQueueSeq),
      requiredLiquiditySeq: uint(requiredLiquiditySeq),
      queueSeq: uint(q[0]),
      liquiditySeq: uint(l[0]),
      inFlight: f[7] as boolean,
      commandId: String(f[0]),
      retries: uint(f[6]),
    };
  }
  if (
    (
      await client.getBlock({ blockNumber: block.number })
    ).hash?.toLowerCase() !== block.hash.toLowerCase()
  )
    throw new Error("Funding snapshot changed; refresh before acting");
  return result;
}
export function fundingHealth(funding: ProviderFunding): string {
  if (funding.debt > 0n) return "Funding required · debt outstanding";
  if (funding.reserve === 0n) return "No provider reserve";
  return "Reserve available · budget unmeasured";
}
