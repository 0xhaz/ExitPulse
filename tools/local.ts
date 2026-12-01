import { createPublicClient, createWalletClient, http } from "viem";
import type { Abi, Address, Hex, TransactionReceipt } from "viem";
import { baseSepolia } from "viem/chains";
import { readFile } from "node:fs/promises";
export const rpc = process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(rpc).hostname))
  throw new Error("Local scripts only accept a loopback Anvil URL.");
export const client = createPublicClient({
  chain: baseSepolia,
  transport: http(rpc),
});
export const wallet = createWalletClient({
  chain: baseSepolia,
  transport: http(rpc),
});
export async function anvil(
  method: string,
  params: unknown[] = [],
): Promise<unknown> {
  const r = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message);
  return d.result;
}
export async function localAccounts() {
  await anvil("anvil_nodeInfo");
  if ((await client.getChainId()) !== 84532)
    throw new Error("Run Anvil with chain ID 84532");
  return wallet.getAddresses();
}
export async function artifact(name: string) {
  return JSON.parse(
    await readFile(
      `contracts/out/${name.startsWith("Local") ? "LocalTransport" : name}.sol/${name}.json`,
      "utf8",
    ),
  ) as {
    abi: Abi;
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
  };
}
export async function deploy(name: string, args: unknown[], account: Address) {
  const a = await artifact(name);
  const hash = await wallet.deployContract({
    abi: a.abi,
    bytecode: a.bytecode.object,
    args,
    account,
  });
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success" || !r.contractAddress)
    throw new Error(`Deployment failed: ${name}`);
  return { address: r.contractAddress, receipt: r };
}
export async function send(
  name: string,
  address: Address,
  functionName: string,
  args: unknown[],
  account: Address,
): Promise<TransactionReceipt> {
  const a = await artifact(name);
  const hash = await wallet.writeContract({
    address,
    abi: a.abi,
    functionName,
    args,
    account,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error(`Reverted: ${functionName}`);
  return receipt;
}
