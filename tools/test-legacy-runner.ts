import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { keccak256 } from "viem";
import type { Address, Hash } from "viem";
import { deploymentSchema } from "../packages/shared/src/manifest";
import { stringify } from "../packages/shared/src/units";
import { startLocalNode } from "./local-chain";
import { installLocalSystem } from "./dual-fixture";
import { DualRelay } from "./dual-relay";

const directory = `evidence/legacy-runner-${new Date().toISOString().replace(/[:.]/g, "-")}`;
await mkdir(`${directory}/receipts`, { recursive: true });
await mkdir(`${directory}/traces`, { recursive: true });
const baseNode = await startLocalNode("base", 84532, 18545, directory, undefined, 6_000_000n);
let lasnaNode: Awaited<ReturnType<typeof startLocalNode>> | undefined;
let child: ReturnType<typeof spawn> | undefined;
try {
  lasnaNode = await startLocalNode("lasna", 5318007, 19545, directory, undefined, 100_000_000_000n);
  const base = baseNode.chain, lasna = lasnaNode.chain;
  const [owner] = await base.accounts(), [engineOwner] = await lasna.accounts();
  await installLocalSystem(lasna, engineOwner);
  const proxy = "0x476F44b11F5C942c58f4c8E3d0300E5710743585" as Address;
  const cron = "0x0000000000000000000000000000000000ffffff" as Address;
  const localProxy = await base.deploy("LocalProxy", [], owner);
  const proxyCode = (await base.client.getCode({ address: localProxy.address }))!;
  await base.rpc("anvil_setCode", [proxy, proxyCode]);
  const localCron = await lasna.deploy("LocalCron", [], engineOwner);
  await lasna.rpc("anvil_setCode", [cron, await lasna.client.getCode({ address: localCron.address })]);
  for (const chain of [base, lasna]) {
    await chain.rpc("anvil_setNextBlockBaseFeePerGas", ["0x0"]);
    await chain.rpc("evm_mine");
    await chain.rpc("anvil_setBlockTimestampInterval", [0]);
  }
  const policy = JSON.parse(await readFile("deployments/legacy-gas-policy.json", "utf8"));
  policy.proxyCodeHash = keccak256(proxyCode);
  policy.parameters = { extraGas: "80000", maxChargeGas: "50000", coefficientPer1000: "1000" };
  // Test-only provider pins stay in this evidence directory. Live CLI has no override flag.
  policy.dependencies = { binding: "storage_slots", delegates: [{ address: localProxy.address, codeHash: keccak256(proxyCode) }], dispatchSlots: [{ slot: `0x${"00".repeat(32)}`, value: `0x${"00".repeat(32)}` }] };
  await writeFile(`${directory}/policy.json`, stringify(policy));
  child = spawn("python3", ["-u", "tools/test_legacy_runner.py", directory], { stdio: "inherit" });
  let childError: Error | undefined;
  child.on("error", error => { childError = error; });
  let relay: DualRelay | undefined;
  const seen = new Set<string>();
  let cursor = 0n;
  const deadline = performance.now() + 300_000;
  while (child.exitCode === null && child.signalCode === null && performance.now() < deadline) {
    if (childError) throw childError;
    let state;
    try { state = JSON.parse(await readFile(`${directory}/state.json`, "utf8")); } catch { await delay(100); continue; }
    if (!relay && state.stages.activate?.status === "confirmed") {
      const m = deploymentSchema.parse({ schemaVersion: 2, deploymentId: "legacy-runner-integration", mode: "LEGACY_4626", environment: "local", base: state.base, lasna: state.lasna, parameters: { assetDecimals: 6, shareDecimals: 6, requestLotShares: "1000000", minAssetPerShareRay: String(10n ** 27n), maxSharesPerCallback: "1000000000" } });
      relay = new DualRelay(base, lasna, m, owner, engineOwner, directory, cron);
      await relay.ingest("lasna", await lasna.client.getTransactionReceipt({ hash: state.stages.activate.transactionHash }));
      cursor = BigInt(state.base.deploymentBlock);
    }
    if (relay) {
      const head = BigInt(await base.rpc("eth_blockNumber"));
      if (cursor <= head) {
        const logs = await base.client.getLogs({ address: [state.base.target, state.base.signalAdapter, state.base.executor] as Address[], fromBlock: cursor, toBlock: head });
        for (const log of logs) {
          if (!log.transactionHash || seen.has(log.transactionHash)) continue;
          seen.add(log.transactionHash);
          await relay.ingest("base", await base.client.getTransactionReceipt({ hash: log.transactionHash as Hash }));
        }
        cursor = head + 1n;
      }
      await relay.flush();
      while (relay.callbacks.length) {
        const result = await relay.deliver(relay.take(), "legacy runner callback");
        if (!result.success) throw new Error("Runner callback failed");
        seen.add(result.receipt.transactionHash);
        await relay.flush();
      }
    }
    await delay(100);
  }
  if (child.exitCode !== 0) throw new Error(`Legacy runner integration did not pass (exit ${child.exitCode})`);
  const verification = JSON.parse(await readFile(`${directory}/evidence/verification.json`, "utf8"));
  deploymentSchema.parse(JSON.parse(await readFile(`${directory}/active.json`, "utf8")));
  await writeFile(`${directory}/verification.json`, stringify({ environment: "local", status: "passed", stages: 29, readOnlyResume: true, commands: verification.commands.length, gasSamples: relay?.samples, limitation: "Owned independent Anvil EVMs and explicit local relay; no real network execution or billing claim." }));
  console.log(`Legacy runner integration passed: ${directory}`);
} finally {
  if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await lasnaNode?.stop();
  await baseNode.stop();
}
