import { readFile, mkdir, writeFile } from "node:fs/promises";
import { decodeEventLog } from "viem";
import type { Address, TransactionReceipt } from "viem";
import { client, send, localAccounts, anvil } from "./local";
import { deploymentSchema } from "../packages/shared/src/manifest";
import { stringify } from "../packages/shared/src/units";
import { ExitPulseQueue4626Abi } from "../packages/shared/src/abi/ExitPulseQueue4626";
import { LocalSystemAbi } from "../packages/shared/src/abi/LocalSystem";
const raw = JSON.parse(await readFile("deployments/local.json", "utf8"));
const m = deploymentSchema.parse(raw);
const b = m.base;
const [owner, alice, bob] = await localAccounts();
const receipts: TransactionReceipt[] = [];
async function pump(initial: TransactionReceipt) {
  const pending = [initial];
  let steps = 0;
  while (pending.length) {
    if (++steps > 100)
      throw new Error("Local transport exceeded bounded drain.");
    const r = pending.shift()!;
    receipts.push(r);
    for (const l of r.logs) {
      if (
        [b.target, b.signalAdapter, b.executor].some(
          (a) => a.toLowerCase() === l.address.toLowerCase(),
        ) &&
        l.topics.length === 4
      ) {
        const record = {
          chainId: 84532n,
          contractAddress: l.address,
          topic0: BigInt(l.topics[0]!),
          topic1: BigInt(l.topics[1]!),
          topic2: BigInt(l.topics[2]!),
          topic3: BigInt(l.topics[3]!),
          data: l.data,
          blockNumber: l.blockNumber,
          opCode: 4n,
          blockHash: BigInt(l.blockHash),
          txHash: BigInt(l.transactionHash),
          logIndex: BigInt(l.logIndex),
        };
        pending.push(
          await send(
            "LocalSystem",
            m.lasna.system as Address,
            "deliverLog",
            [m.lasna.engine, record],
            owner,
          ),
        );
      }
      if (l.address.toLowerCase() === m.lasna.system.toLowerCase()) {
        try {
          const e = decodeEventLog({
            abi: LocalSystemAbi,
            data: l.data,
            topics: l.topics,
          });
          if (e.eventName === "Requested")
            pending.push(
              await send(
                "LocalProxy",
                b.callbackProxy as Address,
                "deliver",
                [e.args.recipient, e.args.engine, e.args.payload],
                owner,
              ),
            );
        } catch (e) {
          if (e instanceof Error && !e.message.includes("signature")) throw e;
        }
      }
    }
  }
}
for (const [user, shares] of [
  [alice, 60_000_000n],
  [bob, 40_000_000n],
] as const) {
  const requested = await client.readContract({
    address: b.target as Address,
    abi: ExitPulseQueue4626Abi,
    functionName: "requestedShares",
    args: [1n, user],
  });
  if (requested === 0n) {
    await send(
      "LegacyVault4626Fixture",
      b.sourceVault as Address,
      "approve",
      [b.target, shares],
      user,
    );
    await pump(
      await send(
        "ExitPulseQueue4626",
        b.target as Address,
        "requestExit",
        [shares, user, 0],
        user,
      ),
    );
  }
}
await anvil("evm_increaseTime", [5]);
await anvil("evm_mine");
const cohort = await client.readContract({
  address: b.target as Address,
  abi: ExitPulseQueue4626Abi,
  functionName: "cohort",
  args: [1n],
});
if (!cohort.isSealed)
  await pump(
    await send(
      "ExitPulseQueue4626",
      b.target as Address,
      "sealIfMature",
      [1n],
      owner,
    ),
  );
await send(
  "MockAsset",
  b.asset as Address,
  "approve",
  [b.pool, 100_000_000n],
  owner,
);
await pump(
  await send(
    "CreditPoolFixture",
    b.pool as Address,
    "repay",
    [25_000_000n],
    owner,
  ),
);
async function claimable(user: Address) {
  return client.readContract({
    address: b.target as Address,
    abi: ExitPulseQueue4626Abi,
    functionName: "claimableAssets",
    args: [1n, user],
  });
}
if (
  (await claimable(alice)) !== 15_000_000n ||
  (await claimable(bob)) !== 10_000_000n
)
  throw new Error("Partial 15/10 allocation failed.");
console.log(
  "Actual local receipts verified: 25 dUSD reserved; Alice 15 / Bob 10 claimable.",
);
if (!process.argv.includes("--partial")) {
  await pump(
    await send(
      "ExitPulseQueue4626",
      b.target as Address,
      "claimAssets",
      [1n, 15_000_000n, alice],
      alice,
    ),
  );
  await pump(
    await send(
      "CreditPoolFixture",
      b.pool as Address,
      "repay",
      [75_000_000n],
      owner,
    ),
  );
  if (
    (await claimable(alice)) !== 45_000_000n ||
    (await claimable(bob)) !== 40_000_000n
  )
    throw new Error("Final allocation failed.");
  await pump(
    await send(
      "ExitPulseQueue4626",
      b.target as Address,
      "claimAssets",
      [1n, 45_000_000n, alice],
      alice,
    ),
  );
  await pump(
    await send(
      "ExitPulseQueue4626",
      b.target as Address,
      "claimAssets",
      [1n, 40_000_000n, bob],
      bob,
    ),
  );
  const reserved = await client.readContract({
    address: b.target as Address,
    abi: ExitPulseQueue4626Abi,
    functionName: "reservedAssets",
  });
  if (reserved !== 0n) throw new Error("Reserves did not reconcile.");
  console.log("Final 75 dUSD settled and claimed. Outstanding reserves: 0.");
}
await mkdir("evidence/local", { recursive: true });
await writeFile("evidence/local/receipts.json", stringify(receipts));
console.log(
  `Saved ${receipts.length} real local EVM receipts to evidence/local/receipts.json. This does not prove live network delivery or latency.`,
);
