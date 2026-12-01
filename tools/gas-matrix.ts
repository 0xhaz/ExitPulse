import assert from "node:assert/strict";
import { encodeFunctionData, keccak256, toHex, decodeEventLog } from "viem";
import type { Address, Hex, TransactionReceipt } from "viem";
import { LocalChain, artifact, findFrame } from "./local-chain";
import { deployDualFixture, depositShares } from "./dual-fixture";

export interface CallbackMeasurement {
  label: string;
  transactionHash: Hex;
  requestedGas: bigint;
  transactionGas: bigint;
  targetGas: bigint;
  targetAvailableGas: bigint;
  success: boolean;
  targetError: string | null;
  providerReserveBefore: bigint;
  providerReserveAfter: bigint;
  providerDebtBefore: bigint;
  providerDebtAfter: bigint;
  contractBalanceBefore: bigint;
  contractBalanceAfter: bigint;
  chargedWei: bigint;
  receipt: TransactionReceipt;
}
export type Fixture = Awaited<ReturnType<typeof deployDualFixture>>;
export type ProxyDelivery = (
  fixture: Fixture,
  payload: Hex,
  label: string,
  requestedGas: bigint,
) => Promise<CallbackMeasurement>;
export interface MatrixResult {
  callbacks: Omit<CallbackMeasurement, "receipt">[];
  claims: { label: string; gas: bigint; transactionHash: Hex }[];
  fixtures: unknown[];
}
export async function measureGasMatrix(
  base: LocalChain,
  proxy: Address,
  callbackSender: Address,
  requestedGas: bigint,
  deliver: ProxyDelivery,
): Promise<MatrixResult> {
  const result: MatrixResult = { callbacks: [], claims: [], fixtures: [] };
  let nonce = 0n;
  const make = async (priced = false, floor = 10n ** 27n) => {
    const f = await deployDualFixture(base, base, {
      priced,
      floor,
      proxy,
      callbackGas: requestedGas,
      callbackSender,
    });
    await base.send(
      "IProviderAccounting",
      proxy,
      "depositTo",
      [f.m.base.executor],
      f.owner,
      { value: 10n ** 18n },
    );
    result.fixtures.push(f.m);
    return f;
  };
  const queue = (f: Fixture, fn: string, args: unknown[] = []) =>
    base.read("ExitPulseQueue4626", f.m.base.target as Address, fn, args);
  const settle = async (
    f: Fixture,
    label: string,
    epoch: bigint,
    cap: bigint,
    expected: number,
    previous?: Hex,
  ) => {
    const id = keccak256(toHex(++nonce, { size: 32 }));
    const payload =
      previous ??
      encodeFunctionData({
        abi: (await artifact("SettlementExecutor")).abi,
        functionName: "settle",
        args: [
          callbackSender,
          id,
          epoch,
          cap,
          await queue(f, "queueSequence"),
          await base.read(
            "LiquiditySignalAdapter",
            f.m.base.signalAdapter as Address,
            "liquiditySequence",
          ),
        ],
      });
    const measurement = await deliver(f, payload, label, requestedGas);
    assert.equal(measurement.success, true, `${label}: target failed`);
    const results = [];
    for (const log of measurement.receipt.logs)
      if (log.address.toLowerCase() === f.m.base.executor.toLowerCase()) {
        try {
          const event = decodeEventLog({
            abi: (await artifact("SettlementExecutor")).abi,
            data: log.data,
            topics: log.topics,
          });
          if (event.eventName === "CommandResultV2")
            results.push(event.args as any);
        } catch {}
      }
    assert.equal(results.length, 1, `${label}: matching ACK required`);
    assert.equal(
      results[0].result,
      expected,
      `${label}: unexpected economic result`,
    );
    if (expected !== 0) {
      assert.equal(results[0].filledShares, 0n);
      assert.equal(results[0].receivedAssets, 0n);
    }
    assert.equal(results[0].duplicate, !!previous);
    const { receipt, ...sample } = measurement;
    result.callbacks.push(sample);
    return { payload, outcome: results[0] };
  };
  const claim = async (
    f: Fixture,
    label: string,
    epoch: bigint,
    controller: Address,
  ) => {
    const amount = await queue(f, "claimableAssets", [epoch, controller]);
    assert.ok(amount > 0n);
    const r = await base.send(
      "ExitPulseQueue4626",
      f.m.base.target as Address,
      "claimAssets",
      [epoch, amount, controller],
      controller,
    );
    await base.trace(r, label);
    result.claims.push({
      label,
      gas: r.gasUsed,
      transactionHash: r.transactionHash,
    });
  };
  const f = await make();
  const b = f.m.base;
  for (const [user, q] of [
    [f.alice, 60_000_000n],
    [f.bob, 40_000_000n],
  ] as const)
    await depositShares(base, f.m, f.sourceName, f.owner, user, q);
  await base.send(
    "CreditPoolFixture",
    b.pool as Address,
    "borrow",
    [100_000_000n],
    f.owner,
  );
  for (const [user, q] of [
    [f.alice, 60_000_000n],
    [f.bob, 40_000_000n],
  ] as const)
    await base.send(
      "ExitPulseQueue4626",
      b.target as Address,
      "requestExit",
      [q, user, 0],
      user,
    );
  await base.advance(5);
  await base.send(
    "ExitPulseQueue4626",
    b.target as Address,
    "sealIfMature",
    [1n],
    f.owner,
  );
  await settle(f, "no-op: wrong FIFO head", 2n, 1_000_000_000n, 1);
  await settle(f, "no-op: no source liquidity", 1n, 1_000_000_000n, 2);
  await base.send(
    "MockAsset",
    b.asset as Address,
    "approve",
    [b.pool, 100_000_000n],
    f.owner,
  );
  await base.send(
    "CreditPoolFixture",
    b.pool as Address,
    "repay",
    [25_000_000n],
    f.owner,
  );
  await settle(f, "no-op: below fair quantum", 1n, 4n, 3);
  await base.send(
    "ExitPulseQueue4626",
    b.target as Address,
    "setPause",
    [1, true],
    f.owner,
  );
  await settle(f, "no-op: settlement paused", 1n, 1_000_000_000n, 4);
  await base.send(
    "ExitPulseQueue4626",
    b.target as Address,
    "setPause",
    [1, false],
    f.owner,
  );
  const partial = await settle(
    f,
    "legacy: fresh partial fill",
    1n,
    1_000_000_000n,
    0,
  );
  assert.equal(partial.outcome.filledShares, 25_000_000n);
  assert.equal(partial.outcome.receivedAssets, 25_000_000n);
  await settle(
    f,
    "legacy: duplicate ACK",
    1n,
    1_000_000_000n,
    0,
    partial.payload,
  );
  assert.equal(await queue(f, "reservedAssets"), 25_000_000n);
  await claim(f, "legacy: first partial claim", 1n, f.alice);
  await base.send(
    "CreditPoolFixture",
    b.pool as Address,
    "repay",
    [75_000_000n],
    f.owner,
  );
  await settle(f, "legacy: final fill with early claim", 1n, 1_000_000_000n, 0);
  await claim(f, "legacy: final Alice claim", 1n, f.alice);
  await claim(f, "legacy: final cohort retirement", 1n, f.bob);
  const refreshPayload = encodeFunctionData({
    abi: (await artifact("SettlementExecutor")).abi,
    functionName: "refresh",
    args: [callbackSender, keccak256(toHex(++nonce, { size: 32 }))],
  });
  const { receipt: refreshReceipt, ...refresh } = await deliver(
    f,
    refreshPayload,
    "legacy: authoritative refresh",
    requestedGas,
  );
  assert.equal(refresh.success, true);
  result.callbacks.push(refresh);
  assert.equal(await queue(f, "reservedAssets"), 0n);

  // Eight full cohorts retained unclaimed: cold first-fill fields, maximum
  // membership/dust writes, late FIFO scans, and eight-entry retirement shifts.
  const p = await make(true);
  const pb = p.m.base;
  for (const user of p.controllers)
    await depositShares(base, p.m, p.sourceName, p.owner, user, 1_000_000_000n);
  for (let epoch = 1; epoch <= 8; epoch++)
    for (const user of p.controllers)
      await base.send(
        "ExitPulseQueue4626",
        pb.target as Address,
        "requestExit",
        [125_000_000n, user, 0],
        user,
      );
  assert.equal((await queue(p, "activeEpochs")).length, 8);
  assert.equal((await queue(p, "cohort", [8n])).members.length, 8);
  await base.send(
    "MockAsset",
    pb.asset as Address,
    "mint",
    [pb.sourceVault, 57n],
    p.owner,
  );
  assert.equal(
    (await base.read(p.sourceName, pb.sourceVault as Address, "previewRedeem", [
      1_000_000_000n,
    ])) % 8n,
    7n,
  );
  await settle(
    p,
    "8 members / 8 active cohorts: fresh final fill + 7 dust writes",
    1n,
    1_000_000_000n,
    0,
  );
  for (let epoch = 2; epoch <= 7; epoch++)
    await settle(
      p,
      `8 active cohorts: advance FIFO head ${epoch}`,
      BigInt(epoch),
      1_000_000_000n,
      0,
    );
  let adjustments = 0;
  while (
    (await base.read(p.sourceName, pb.sourceVault as Address, "previewRedeem", [
      1_000_000_000n,
    ])) %
      8n !==
    7n
  ) {
    if (++adjustments > 8)
      throw new Error("Could not construct bounded final-dust stress case");
    await base.send(
      "MockAsset",
      pb.asset as Address,
      "mint",
      [pb.sourceVault, 1n],
      p.owner,
    );
  }
  await settle(
    p,
    "8 members / 8 active cohorts: last FIFO head + 7 dust writes",
    8n,
    1_000_000_000n,
    0,
  );
  assert.equal((await queue(p, "activeEpochs")).length, 8);
  for (const user of p.controllers.slice(0, 7))
    await claim(p, "8 active cohorts: first-controller claim", 1n, user);
  await claim(
    p,
    "8 active cohorts: last claim shifts seven entries",
    1n,
    p.controllers[7],
  );
  assert.equal((await queue(p, "activeEpochs")).length, 7);

  const floor = await make(true, 2n * 10n ** 27n);
  const fb = floor.m.base;
  await depositShares(
    base,
    floor.m,
    floor.sourceName,
    floor.owner,
    floor.alice,
    5_000_000n,
  );
  await base.send(
    "ExitPulseQueue4626",
    fb.target as Address,
    "requestExit",
    [5_000_000n, floor.alice, 0],
    floor.alice,
  );
  await base.advance(5);
  await base.send(
    "ExitPulseQueue4626",
    fb.target as Address,
    "sealIfMature",
    [1n],
    floor.owner,
  );
  await settle(floor, "no-op: below minimum price", 1n, 1_000_000_000n, 5);
  assert.equal(await queue(floor, "trackedEscrowShares"), 5_000_000n);
  return result;
}
