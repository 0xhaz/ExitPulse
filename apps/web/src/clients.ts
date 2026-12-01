import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { createPublicClient } from "viem";
import { baseSepolia, lasna } from "@exitpulse/shared";
const localMode = import.meta.env.MODE === "anvil";
export const baseRpc =
  import.meta.env.VITE_BASE_RPC_URL ||
  (localMode ? "http://127.0.0.1:8545" : "https://sepolia.base.org");
export const baseClient = createPublicClient({
  chain: baseSepolia,
  transport: http(baseRpc, { timeout: 5000, retryCount: 1 }),
});
export const lasnaRpc =
  import.meta.env.VITE_LASNA_RPC_URL ||
  (localMode ? "http://127.0.0.1:9545" : "https://lasna-rpc.rnk.dev/");
export const lasnaClient = createPublicClient({
  chain: lasna,
  transport: http(lasnaRpc, { timeout: 5000, retryCount: 0 }),
});
export const config = createConfig({
  chains: [baseSepolia, lasna],
  connectors: [injected()],
  transports: {
    [baseSepolia.id]: http(baseRpc),
    [lasna.id]: http(lasnaRpc),
  },
});
