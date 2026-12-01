import { createPublicClient, createWalletClient, custom, http } from "viem";
import type { EIP1193Provider } from "viem";
import { baseSepolia } from "viem/chains";
import { createExitPulseSdk } from "@exitpulse/sdk";
import type { PreparedExitPulseTransaction } from "@exitpulse/sdk";

// Pass the actual app origin and an already connected wallet provider.
export async function connectExitPulse(
  appOrigin: string,
  provider: EIP1193Provider,
) {
  const response = await fetch(new URL("/deployment.json", appOrigin));
  if (!response.ok) throw new Error("Deployment manifest unavailable");
  const publicClient = createPublicClient({
    chain: baseSepolia,
    transport: http("https://sepolia.base.org"),
  });
  const wallet = createWalletClient({
    chain: baseSepolia,
    transport: custom(provider),
  });
  const sdk = createExitPulseSdk({
    deployment: await response.json(),
    publicClient,
  });
  await sdk.verifyDeployment();
  return { sdk, wallet, publicClient };
}
type Connection = Awaited<ReturnType<typeof connectExitPulse>>;

async function sendPrepared(
  connection: Connection,
  tx: PreparedExitPulseTransaction,
) {
  const { wallet, publicClient } = connection;
  const [account] = await wallet.getAddresses();
  if (!account || account.toLowerCase() !== tx.account.toLowerCase())
    throw new Error("Wallet account changed. Prepare the call again.");
  if ((await wallet.getChainId()) !== tx.chainId)
    throw new Error("Switch the wallet to Base Sepolia.");
  // This function asks the connected wallet to sign and broadcast.
  const hash = await wallet.sendTransaction(tx);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted");
  return receipt;
}

// Call from a user action. Approval and request each need wallet confirmation.
export async function requestWithdrawal(
  connection: Connection,
  shareText: string,
) {
  const [controller] = await connection.wallet.getAddresses();
  if (!controller) throw new Error("Connect a wallet");
  const state = await connection.sdk.getAccount(controller);
  const shares = connection.sdk.parseShares(shareText, state.shares);
  if (state.allowance < shares)
    await sendPrepared(
      connection,
      await connection.sdk.prepareApproval(controller, shares),
    );
  const receipt = await sendPrepared(
    connection,
    await connection.sdk.prepareRequestExit(controller, shares),
  );
  return {
    receipt,
    epoch: connection.sdk.getRequestEpoch(receipt, controller),
  };
}

// Read the actual epoch from the request receipt before calling this function.
export async function claimWithdrawal(connection: Connection, epoch: bigint) {
  const [controller] = await connection.wallet.getAddresses();
  if (!controller) throw new Error("Connect a wallet");
  return sendPrepared(
    connection,
    await connection.sdk.prepareClaim(controller, epoch),
  );
}
