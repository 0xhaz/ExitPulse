import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { keccak256 } from "viem";
import type { Address, TransactionReceipt } from "viem";
import {
  HistoryReader,
  correlateCommands,
} from "../packages/shared/src/history";
import { readFunding } from "../packages/shared/src/funding";
import { stringify } from "../packages/shared/src/units";
import { startLocalNode } from "./local-chain";
import {
  SYSTEM,
  installLocalSystem,
  deployDualFixture,
  depositShares,
  saveDualManifest,
} from "./dual-fixture";
import { DualRelay } from "./dual-relay";
import { loadGasPolicy } from "./gas-policy";

const directory = `evidence/dual-${new Date().toISOString().replace(/[:.]/g, "-")}`;
await mkdir(`${directory}/receipts`, { recursive: true });
await mkdir(`${directory}/traces`, { recursive: true });
const nodes: Awaited<ReturnType<typeof startLocalNode>>[] = [];
for (const [event, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)
  process.once(event, () => {
    void Promise.all(nodes.map((n) => n.stop())).finally(() =>
      process.exit(code),
    );
  });
const controls: string[] = [];
try {
  nodes.push(await startLocalNode("base", 84532, 18545, directory));
  nodes.push(await startLocalNode("lasna", 5318007, 19545, directory));
  const [base, lasna] = nodes.map((n) => n.chain);
  const [owner] = await base.accounts();
  const [engineOwner] = await lasna.accounts();
  await installLocalSystem(lasna, engineOwner);
  const gasPolicy = await loadGasPolicy();
  const fixture = await deployDualFixture(base, lasna, {
    callbackGas: BigInt(gasPolicy.callbackGas),
  });
  const { m, alice, bob, sourceName } = fixture;
  const b = m.base;
  const eng = m.lasna.engine as Address;
  const cron = (await lasna.read("ExitPulseReactive", eng, "CRON")) as Address;
  const cronCode = await lasna.deploy("LocalCron", [], engineOwner);
  await lasna.rpc("anvil_setCode", [
    cron,
    await lasna.client.getCode({ address: cronCode.address }),
  ]);
  const relay = new DualRelay(
    base,
    lasna,
    m,
    owner,
    engineOwner,
    directory,
    cron,
  );
  await relay.ingest("lasna", fixture.activation!);
  await saveDualManifest(directory, fixture);
  for (const [chain, provider, target, value] of [
    [base, b.callbackProxy, b.executor, 10n ** 15n],
    [lasna, SYSTEM, eng, 10n ** 17n],
  ] as const)
    await chain.send(
      "LocalSystem",
      provider as Address,
      "depositTo",
      [target],
      owner,
      { value },
    );
  for (const [user, q] of [
    [alice, 60_000_000n],
    [bob, 40_000_000n],
  ] as const)
    await depositShares(base, m, sourceName, owner, user, q);
  await base.send(
    "CreditPoolFixture",
    b.pool as Address,
    "borrow",
    [100_000_000n],
    owner,
  );
  await base.send(
    "MockAsset",
    b.asset as Address,
    "approve",
    [b.pool, 125_000_000n],
    owner,
  );
  const queue = (name: string, args: unknown[] = []) =>
    base.read("ExitPulseQueue4626", b.target as Address, name, args);
  const engine = (name: string) => lasna.read("ExitPulseReactive", eng, name);
  const feed = async (
    r: TransactionReceipt,
    order: "normal" | "ack-first" = "normal",
  ) => {
    await relay.ingest("base", r);
    await relay.flush(order);
  };
  const request = async (user: Address, q: bigint) =>
    feed(
      await base.send(
        "ExitPulseQueue4626",
        b.target as Address,
        "requestExit",
        [q, user, 0],
        user,
      ),
    );
  const repay = async (amount: bigint) =>
    base.send("CreditPoolFixture", b.pool as Address, "repay", [amount], owner);
  console.log(
    `Two-EVM fixture: Base 84532 / Lasna 5318007. Evidence: ${directory}`,
  );
  const origin = await base.send(
    "ExitPulseQueue4626",
    b.target as Address,
    "publishQueueSnapshot",
    [],
    owner,
  );
  await feed(origin);
  const originalFact = relay.fact(
    "base",
    origin.logs.find((l) => l.topics.length === 4)!,
  );
  const acceptedQueue = (await engine("queue"))[0];
  await relay.forward(
    { ...originalFact, chainId: 5318007n, topic3: 999_999n },
    "reject wrong origin chain",
    true,
  );
  assert.equal((await engine("queue"))[0], acceptedQueue);
  await relay.forward(
    { ...originalFact, contractAddress: b.pool as Address, topic3: 999_999n },
    "reject wrong origin emitter",
    true,
  );
  assert.equal((await engine("queue"))[0], acceptedQueue);
  await assert.rejects(() =>
    lasna.send("ExitPulseReactive", eng, "react", [originalFact], engineOwner),
  );
  controls.push(
    "Wrong-chain/emitter facts are ignored and direct non-system react calls revert",
  );
  await feed(
    await base.send(
      "LiquiditySignalAdapter",
      b.signalAdapter as Address,
      "publishSnapshot",
      [],
      owner,
    ),
  );
  assert.equal(relay.callbacks.length, 0);
  controls.push("No demand / no capacity dispatches nothing");
  await feed(await repay(25_000_000n));
  assert.equal(relay.callbacks.length, 0);
  controls.push("Capacity alone dispatches nothing");
  await feed(
    await base.send(
      "CreditPoolFixture",
      b.pool as Address,
      "borrow",
      [25_000_000n],
      owner,
    ),
  );
  await request(alice, 60_000_000n);
  await request(bob, 40_000_000n);
  assert.equal(relay.callbacks.length, 0);
  await base.advance(5);
  await feed(
    await base.send(
      "ExitPulseQueue4626",
      b.target as Address,
      "sealIfMature",
      [1n],
      owner,
    ),
  );
  assert.equal(relay.callbacks.length, 0);
  controls.push("Sealed demand without capacity dispatches nothing");
  await feed(await repay(25_000_000n));
  const first = relay.take();
  assert.equal(first.functionName, "settle");
  await relay.audit({
    type: "transport-drop",
    stage: "initial callback",
    commandId: first.commandId,
  });
  await relay.tick(15);
  const second = relay.take();
  assert.equal(second.payload, first.payload);
  assert.equal(
    (await relay.deliver(second, "low-gas callback rollback", 30_000n)).success,
    false,
  );
  assert.equal(await queue("reservedAssets"), 0n);
  assert.equal(await queue("trackedEscrowShares"), 100_000_000n);
  await relay.tick(30);
  const third = relay.take();
  assert.equal(third.payload, first.payload);
  assert.equal(
    (await relay.deliver(third, "25 dUSD partial fill")).success,
    true,
  );
  assert.equal(await queue("claimableAssets", [1n, alice]), 15_000_000n);
  assert.equal(await queue("claimableAssets", [1n, bob]), 10_000_000n);
  const ack = relay.facts.find(
    (f) => f.contractAddress.toLowerCase() === b.executor.toLowerCase(),
  );
  assert.ok(ack);
  relay.facts.splice(relay.facts.indexOf(ack), 1);
  await relay.audit({
    type: "transport-drop",
    stage: "ACK",
    identity: ack.identity,
  });
  await relay.flush();
  assert.equal((await engine("flight"))[7], true);
  await relay.tick(60);
  const fourth = relay.take();
  assert.equal(fourth.payload, first.payload);
  assert.equal(
    (await relay.deliver(fourth, "duplicate callback after lost ACK")).success,
    true,
  );
  await relay.flush("ack-first");
  assert.equal((await engine("flight"))[7], false);
  assert.equal(await queue("reservedAssets"), 25_000_000n);
  assert.equal(await queue("trackedEscrowShares"), 75_000_000n);
  controls.push(
    "Dropped callback, low gas, lost ACK and same-ID retries produce one 25 dUSD fill",
  );

  // Both providers block delivery on debt, while already-funded Base claims work.
  await lasna.send(
    "LocalSystem",
    SYSTEM,
    "setDebt",
    [eng, 10n ** 16n],
    engineOwner,
  );
  await base.send(
    "LocalProxy",
    b.callbackProxy as Address,
    "setDebt",
    [b.executor, 10n ** 15n],
    owner,
  );
  await assert.rejects(() =>
    base.send(
      "LocalProxy",
      b.callbackProxy as Address,
      "deliverBounded",
      [b.executor, eng, first.payload, 1_370_000n],
      owner,
    ),
  );
  await base.send(
    "ExitPulseQueue4626",
    b.target as Address,
    "claimAssets",
    [1n, 15_000_000n, alice],
    alice,
  );
  await base.send(
    "ExitPulseQueue4626",
    b.target as Address,
    "claimAssets",
    [1n, 10_000_000n, bob],
    bob,
  );
  assert.equal(await queue("reservedAssets"), 0n);
  controls.push(
    "Funded Base claims succeed while engine and executor are in debt",
  );
  await base.send(
    "LocalProxy",
    b.callbackProxy as Address,
    "depositTo",
    [b.executor],
    owner,
    { value: 4n * 10n ** 14n },
  );
  assert.equal(
    await base.read("LocalProxy", b.callbackProxy as Address, "debt", [
      b.executor,
    ]),
    6n * 10n ** 14n,
  );
  await base.raw(
    b.executor as Address,
    "0x",
    owner,
    "fund executor debt shortfall",
    { value: 6n * 10n ** 14n },
  );
  await base.send(
    "SettlementExecutor",
    b.executor as Address,
    "coverDebt",
    [],
    bob,
  );
  assert.equal(
    await base.read("LocalProxy", b.callbackProxy as Address, "debt", [
      b.executor,
    ]),
    0n,
  );
  await lasna.send("LocalSystem", SYSTEM, "depositTo", [eng], engineOwner, {
    value: 5n * 10n ** 15n,
  });
  assert.equal(
    await lasna.read("LocalSystem", SYSTEM, "debt", [eng]),
    5n * 10n ** 15n,
  );
  await assert.rejects(() =>
    lasna.send("ExitPulseReactive", eng, "resume", [], engineOwner),
  );
  await lasna.raw(eng, "0x", engineOwner, "fund engine debt shortfall", {
    value: 5n * 10n ** 15n,
  });
  await lasna.send("ExitPulseReactive", eng, "coverDebt", [], engineOwner);
  assert.equal(await lasna.read("LocalSystem", SYSTEM, "debt", [eng]), 0n);
  controls.push(
    "Partial reserve deposits clear debt first; fixed-provider coverDebt clears remaining native debt",
  );

  // Miss the capacity publication during downtime; resume must request authoritative facts.
  const missed = await repay(75_000_000n);
  await relay.audit({
    type: "transport-drop",
    stage: "capacity publication during downtime",
    transactionHash: missed.transactionHash,
  });
  await relay.resume();
  const refresh = relay.take();
  assert.equal(refresh.functionName, "refresh");
  assert.equal(
    (await relay.deliver(refresh, "refresh authoritative Base facts")).success,
    true,
  );
  assert.equal(await queue("reservedAssets"), 0n);
  await relay.flush("ack-first");
  const final = relay.take();
  assert.equal(final.functionName, "settle");
  assert.notEqual(final.commandId, first.commandId);
  for (const seconds of [15, 30, 60]) {
    await relay.tick(seconds);
    const retry = relay.take();
    assert.equal(retry.payload, final.payload);
  }
  await relay.tick(60);
  assert.equal(await engine("recoverySuspended"), true);
  assert.equal(await engine("cronEnabled"), false);
  const attempts = relay.dispatches.length;
  await relay.tick(60);
  assert.equal(relay.dispatches.length, attempts);
  await relay.resume();
  const resumed = relay.take();
  assert.equal(resumed.payload, final.payload);
  assert.equal(
    (
      await relay.deliver(
        resumed,
        "75 dUSD final fill after bounded suspension",
      )
    ).success,
    true,
  );
  await relay.flush("ack-first");
  assert.equal(await queue("claimableAssets", [1n, alice]), 45_000_000n);
  assert.equal(await queue("claimableAssets", [1n, bob]), 30_000_000n);
  controls.push(
    "Refresh recovers a missed publication; retry exhaustion unsubscribes cron; resume preserves unresolved payload",
  );
  for (const [user, q] of [
    [alice, 45_000_000n],
    [bob, 30_000_000n],
  ] as const)
    await feed(
      await base.send(
        "ExitPulseQueue4626",
        b.target as Address,
        "claimAssets",
        [1n, q, user],
        user,
      ),
    );
  assert.equal(await queue("reservedAssets"), 0n);
  assert.equal(await queue("trackedEscrowShares"), 0n);
  assert.equal((await queue("activeEpochs")).length, 0);
  assert.equal(
    await base.read("MockAsset", b.asset as Address, "balanceOf", [alice]),
    60_000_000n,
  );
  assert.equal(
    await base.read("MockAsset", b.asset as Address, "balanceOf", [bob]),
    40_000_000n,
  );
  assert.equal(
    await base.read("CreditPoolFixture", b.pool as Address, "principal"),
    0n,
  );
  assert.equal(await engine("cronEnabled"), false);
  const baseHistory = await new HistoryReader(m, "base", base.client).scan();
  const engineHistory = await new HistoryReader(
    m,
    "lasna",
    lasna.client,
  ).scan();
  const commands = correlateCommands([
    ...baseHistory.events,
    ...engineHistory.events,
  ]);
  assert.equal(commands.length, 2);
  assert.ok(
    commands.every(
      (c) => c.exactFacts && c.fills.length === 1 && !c.issues.length,
    ),
  );
  const isolation = {
    baseChainId: await base.client.getChainId(),
    engineChainId: await lasna.client.getChainId(),
    sharedAddress: b.asset,
    baseCodeHash: keccak256(
      (await base.client.getCode({ address: b.asset as Address }))!,
    ),
    engineChainCodeHash: keccak256(
      (await lasna.client.getCode({ address: b.asset as Address }))!,
    ),
  };
  assert.notEqual(isolation.baseCodeHash, isolation.engineChainCodeHash);
  const summary = {
    status: "passed",
    checkedAt: new Date().toISOString(),
    deployment: m.deploymentId,
    transport:
      "Two separate Anvil processes / independent state / explicit subscription-aware relay",
    ...isolation,
    controls,
    commands: commands.length,
    economicFills: commands.reduce((n, c) => n + c.fills.length, 0),
    sourceShares: "100000000",
    receivedAndClaimedAssets: "100000000",
    aliceAssets: "60000000",
    bobAssets: "40000000",
    outstandingReserves: "0",
    outstandingEscrow: "0",
    gasSamples: relay.samples,
    providerAccounting: {
      base: await readFunding(base.client, m, "base"),
      lasna: await readFunding(lasna.client, m, "lasna"),
    },
    notMeasured: [
      "Real network latency",
      "Actual Lasna system/precompile billing",
      "Real callback proxy overhead (separate fork check)",
    ],
  };
  await Promise.all([
    writeFile(`${directory}/verification.json`, stringify(summary) + "\n"),
    writeFile(`${directory}/commands.json`, stringify(commands) + "\n"),
    writeFile(
      "deployments/last-dual-check.json",
      stringify({ directory, status: "passed" }) + "\n",
    ),
  ]);
  console.log(
    `Passed: ${controls.length} controls, 2 exact commands, 100 dUSD reconciled; ${relay.samples.length} gas samples. ${directory}/verification.json`,
  );
} catch (error) {
  await writeFile(
    `${directory}/failure.json`,
    stringify({
      status: "failed",
      error:
        error instanceof Error
          ? error.message
          : "Dual-chain verification failed",
    }) + "\n",
  );
  throw error;
} finally {
  for (const node of nodes.reverse()) await node.stop();
}
