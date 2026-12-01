import { readFile, writeFile, mkdir } from "node:fs/promises";
import {
  createPublicClient,
  formatEther,
  getAddress,
  http,
  keccak256,
} from "viem";
import { z } from "zod";
import { IProviderAccountingAbi } from "../packages/shared/src/abi/IProviderAccounting";
import { stringify } from "../packages/shared/src/units";

async function main() {
  const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
  const settings = z
    .object({
      guardianAddress: address,
      deployerAddress: address.nullable(),
      keystoreAccount: z.string().nullable(),
    })
    .parse({
      ...JSON.parse(
        await readFile("deployments/testnet-accounts.json", "utf8"),
      ),
      ...(process.env.DEPLOYER_ADDRESS
        ? { deployerAddress: process.env.DEPLOYER_ADDRESS }
        : {}),
      ...(process.env.DEPLOYER_KEYSTORE_ACCOUNT
        ? { keystoreAccount: process.env.DEPLOYER_KEYSTORE_ACCOUNT }
        : {}),
    });
  const guardian = getAddress(settings.guardianAddress.toLowerCase());
  const deployer = settings.deployerAddress
    ? getAddress(settings.deployerAddress.toLowerCase())
    : null;
  const networks = [
    {
      name: "Base Sepolia",
      chainId: 84532,
      symbol: "ETH",
      rpc: process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org",
      provider: "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
    },
    {
      name: "Lasna",
      chainId: 5318007,
      symbol: "lREACT",
      rpc: process.env.LASNA_RPC_URL || "https://lasna-rpc.rnk.dev/",
      provider: "0x8888888888888888888888888888888888888888",
    },
  ] as const;

  const checks = await Promise.all(
    networks.map(async (network) => {
      const client = createPublicClient({
        transport: http(network.rpc, { timeout: 10000, retryCount: 0 }),
      });
      const provider = network.provider;
      const [
        chainId,
        head,
        code,
        guardianBalance,
        deployerBalance,
        extraGas,
        chargeGas,
        coefficient,
      ] = await Promise.all([
        client.getChainId(),
        client.getBlockNumber(),
        client.getCode({ address: provider }),
        client.getBalance({ address: guardian }),
        deployer
          ? client.getBalance({ address: deployer })
          : Promise.resolve(null),
        client.readContract({
          address: provider,
          abi: IProviderAccountingAbi,
          functionName: "_extraGas",
        }),
        client.readContract({
          address: provider,
          abi: IProviderAccountingAbi,
          functionName: "_maxChargeGas",
        }),
        client.readContract({
          address: provider,
          abi: IProviderAccountingAbi,
          functionName: "_gasPriceCoeffPer1000",
        }),
      ]);
      if (chainId !== network.chainId || !code || code === "0x")
        throw new Error(`${network.name}: chain/provider mismatch`);
      return {
        network: network.name,
        chainId,
        head,
        provider,
        providerCodeHash: keccak256(code),
        guardian: {
          address: guardian,
          balanceWei: guardianBalance,
          nativeBalance: formatEther(guardianBalance),
          symbol: network.symbol,
        },
        deployer: deployer
          ? {
              address: deployer,
              balanceWei: deployerBalance,
              nativeBalance: formatEther(deployerBalance!),
              symbol: network.symbol,
            }
          : null,
        providerFees: {
          extraGas,
          maxChargeGas: chargeGas,
          gasPriceCoeffPer1000: coefficient,
        },
      };
    }),
  );
  await mkdir("evidence/preflight", { recursive: true });
  await writeFile(
    "evidence/preflight/ping-accounts.json",
    stringify({
      checkedAt: new Date().toISOString(),
      guardian,
      deployer,
      keystoreAccount: settings.keystoreAccount,
      signerResolved: deployer !== null && settings.keystoreAccount !== null,
      balancesDoNotProveAdequateGasBudget: true,
      checks,
      livePingStatus: "Not run. No transaction submitted by this command.",
    }) + "\n",
  );
  for (const check of checks)
    console.log(
      `${check.network}: guardian ${check.guardian.nativeBalance} ${check.guardian.symbol}; provider fee configuration read.`,
    );
  console.log(
    deployer
      ? "Deployer address configured; confirm signer ownership and budget before broadcast."
      : "Gas-paying deployer is not configured. The guardian may be separate.",
  );
}
main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message.split("\n")[0]
      : "Ping preflight failed",
  );
  process.exitCode = 1;
});
