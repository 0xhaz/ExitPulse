import { readFile } from "node:fs/promises";
import { keccak256 } from "viem";
import type { Address, Hex } from "viem";
import { artifact } from "./local-chain";
export interface FrozenGasPolicy {
  callbackGas: string;
  maxSharesPerCallback: string;
  evidenceDirectory: string;
  proxy: Address;
  proxyCodeHash: Hex;
  parameters: {
    extraGas: string;
    maxChargeGas: string;
    coefficientPer1000: string;
  };
  dependencies: {
    delegates: { address: Address; codeHash: Hex }[];
    dispatchSlots: { slot: Hex; value: Hex }[];
    binding: string;
  };
}

export async function loadGasPolicy() {
  const policy = JSON.parse(
    await readFile("deployments/legacy-gas-policy.json", "utf8"),
  );
  if (
    policy.status !== "base_proxy_fork_validated" ||
    !/^\d+$/.test(policy.callbackGas ?? "") ||
    BigInt(policy.callbackGas) < 100_000n ||
    BigInt(policy.callbackGas) > 1_500_000n ||
    policy.maxSharesPerCallback !== "1000000000" ||
    policy.shareDecimals !== 6 ||
    policy.maxControllersPerCohort !== 8 ||
    policy.maxActiveCohorts !== 8 ||
    policy.minimumForwardedHeadroomPercent !== 30
  )
    throw new Error("Invalid or unsupported frozen gas policy");
  const names = [
    "ExitPulseQueue4626",
    "SettlementExecutor",
    "LiquiditySignalAdapter",
    "LegacyVault4626Fixture",
    "PricedSource",
    "ExitPulseReactive",
  ];
  for (const name of names) {
    if (
      policy.sourceBytecodeHashes?.[name] !==
      keccak256((await artifact(name)).bytecode.object)
    )
      throw new Error(
        `${name} compiled bytecode differs from the fork-validated gas policy. Rebuild and rerun pnpm gas:proxy-fork before deployment.`,
      );
  }
  if (
    !policy.dependencies?.delegates?.length ||
    !["storage_slots", "router_runtime_code"].includes(
      policy.dependencies.binding,
    )
  )
    throw new Error(
      "Gas policy lacks pinned proxy implementation dependencies",
    );
  return policy as FrozenGasPolicy;
}
