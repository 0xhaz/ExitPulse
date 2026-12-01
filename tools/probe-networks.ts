import { createPublicClient, http, keccak256 } from "viem";
import { mkdir, writeFile } from "node:fs/promises";
const networks = [
  {
    name: "base-sepolia",
    chainId: 84532,
    rpc: process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org",
    provider: "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
  },
  {
    name: "lasna",
    chainId: 5318007,
    rpc: process.env.LASNA_RPC_URL || "https://lasna-rpc.rnk.dev/",
    provider: "0x8888888888888888888888888888888888888888",
  },
] as const;
const result = await Promise.all(
  networks.map(async (n) => {
    try {
      const c = createPublicClient({
        transport: http(n.rpc, { timeout: 8000, retryCount: 0 }),
      });
      const [chainId, head, code] = await Promise.all([
        c.getChainId(),
        c.getBlockNumber(),
        c.getCode({ address: n.provider }),
      ]);
      return {
        network: n.name,
        expectedChainId: n.chainId,
        chainId,
        head: head.toString(),
        codeExists: !!code && code !== "0x",
        providerCodeHash: code && code !== "0x" ? keccak256(code) : null,
        status:
          chainId === n.chainId && !!code && code !== "0x"
            ? "passed"
            : "failed",
        error: null,
      };
    } catch (e) {
      return {
        network: n.name,
        expectedChainId: n.chainId,
        status: "failed",
        error: (e as Error).message.split("\n")[0],
      };
    }
  }),
);
await mkdir("evidence/preflight", { recursive: true });
await writeFile(
  "evidence/preflight/networks.json",
  JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      checks: result,
      ping: "Not run; needs configured funded deployment account.",
    },
    null,
    2,
  ) + "\n",
);
for (const r of result)
  console.log(`${r.network}: ${r.status}${r.error ? ` (${r.error})` : ""}`);
if (result.some((r) => r.status !== "passed")) process.exitCode = 1;
