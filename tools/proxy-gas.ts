import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  createPublicClient,
  http,
  decodeAbiParameters,
  encodeAbiParameters,
  concat,
  keccak256,
  toHex,
  encodeFunctionData,
  decodeFunctionData,
} from "viem";
import type { Address, Hex } from "viem";
import { stringify } from "../packages/shared/src/units";
import { OmniPingReceiverAbi } from "../packages/shared/src/abi/OmniPingReceiver";
import { startLocalNode, artifact, findFrame } from "./local-chain";
import type { LocalChain } from "./local-chain";
import { deployDualFixture } from "./dual-fixture";
import { measureGasMatrix } from "./gas-matrix";
import { pinProxyDependencies } from "./proxy-pins";
import type { CallbackMeasurement, Fixture, ProxyDelivery } from "./gas-matrix";

const directory = `evidence/proxy-gas-${new Date().toISOString().replace(/[:.]/g, "-")}`;
await mkdir(`${directory}/receipts`, { recursive: true });
await mkdir(`${directory}/traces`, { recursive: true });
const proxy = "0x476F44b11F5C942c58f4c8E3d0300E5710743585" as Address;
const remote = createPublicClient({
  transport: http("https://sepolia.base.org", {
    timeout: 20_000,
    retryCount: 0,
  }),
});
const lasnaRemote = createPublicClient({
  transport: http("https://lasna-rpc.rnk.dev/", {
    timeout: 20_000,
    retryCount: 0,
  }),
});
const encoding = [{ type: "uint8" }, { type: "bytes" }] as const;
const configType = [
  {
    type: "tuple",
    components: [
      { name: "chainId", type: "uint256" },
      { name: "recipient", type: "address" },
      { name: "gasLimit", type: "uint64" },
      { name: "payload", type: "bytes" },
    ],
  },
] as const;
const round = (n: bigint, d: bigint) => ((n + d - 1n) / d) * d;
let node: Awaited<ReturnType<typeof startLocalNode>> | undefined;
for (const [event, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)
  process.once(event, () => {
    void (node?.stop() ?? Promise.resolve()).finally(() => process.exit(code));
  });
try {
  const ping = JSON.parse(
    await readFile("deployments/ping.base-sepolia-lasna.json", "utf8"),
  );
  assert.equal(ping.status, "passed");
  assert.equal(await remote.getChainId(), 84532);
  assert.equal(await lasnaRemote.getChainId(), 5318007);
  const tx = await remote.getTransaction({
    hash: ping.evidence.baseCallbackTx,
  });
  const receipt = await remote.getTransactionReceipt({ hash: tx.hash });
  assert.equal(receipt.status, "success");
  assert.equal(tx.to?.toLowerCase(), proxy.toLowerCase());
  assert.equal(
    (await remote.getBlock({ blockNumber: receipt.blockNumber })).hash,
    receipt.blockHash,
  );
  // No guessed method signature: preserve the observed selector and require an
  // exact decode/re-encode match against the already successful public call.
  const selector = tx.input.slice(0, 10) as Hex;
  const [version, encoded] = decodeAbiParameters(
    encoding,
    `0x${tx.input.slice(10)}`,
  );
  const [original] = decodeAbiParameters(configType, encoded);
  assert.equal(
    concat([
      selector,
      encodeAbiParameters(encoding, [
        version,
        encodeAbiParameters(configType, [original]),
      ]),
    ]).toLowerCase(),
    tx.input.toLowerCase(),
  );
  assert.equal(original.chainId, 84532n);
  assert.equal(
    original.recipient.toLowerCase(),
    ping.base.receiver.toLowerCase(),
  );
  assert.equal(original.gasLimit, BigInt(ping.callbackGas));
  const originalArgs = decodeFunctionDataForPing(original.payload);
  assert.equal(
    String(originalArgs[0]).toLowerCase(),
    ping.lasna.engine.toLowerCase(),
  );
  assert.equal(originalArgs[1], BigInt(ping.evidence.nonce));
  assert.equal(
    originalArgs[2].toLowerCase(),
    ping.evidence.challenge.toLowerCase(),
  );
  const callbackSender = ping.lasna.engine as Address;
  node = await startLocalNode(
    "base-fork",
    84532,
    20545,
    directory,
    receipt.blockNumber,
  );
  const base = node.chain;
  const [owner] = await base.accounts();
  await base.rpc("anvil_impersonateAccount", [tx.from]);
  await base.rpc("anvil_setBalance", [tx.from, toHex(100n * 10n ** 18n)]);
  const providerAbi = (await artifact("IProviderAccounting")).abi;
  const read = async (chain: LocalChain, fn: string, args: unknown[] = []) =>
    chain.client.readContract({
      address: proxy,
      abi: providerAbi,
      functionName: fn,
      args,
    }) as Promise<bigint>;
  const [extra, charge, coefficient] = await Promise.all([
    read(base, "_extraGas"),
    read(base, "_maxChargeGas"),
    read(base, "_gasPriceCoeffPer1000"),
  ]);
  const forkCode = keccak256((await base.client.getCode({ address: proxy }))!);
  const currentCode = keccak256((await remote.getCode({ address: proxy }))!);
  assert.equal(
    forkCode,
    currentCode,
    "Proxy bytecode changed since the recorded callback; review before freezing a gas policy",
  );
  const measurements: Omit<CallbackMeasurement, "receipt">[] = [];
  const deliver: ProxyDelivery = async (
    f: Fixture,
    payload: Hex,
    label: string,
    requestedGas: bigint,
  ) => {
    const recipient = f.m.base.executor as Address;
    const [beforeReserve, beforeDebt, beforeBalance] = await Promise.all([
      read(base, "reserves", [recipient]),
      read(base, "debt", [recipient]),
      base.client.getBalance({ address: recipient }),
    ]);
    const config = encodeAbiParameters(configType, [
      { chainId: 84532n, recipient, gasLimit: requestedGas, payload },
    ]);
    const data = concat([
      selector,
      encodeAbiParameters(encoding, [version, config]),
    ]);
    const r = await base.raw(proxy, data, tx.from, label, {
      gas: requestedGas,
      gasPrice: 12_000_000n,
    });
    const trace = await base.trace(r, label);
    const target = findFrame(trace, recipient, payload.slice(0, 10));
    if (!target?.gasUsed || !target.gas)
      throw new Error(`${label}: actual proxy never called the target`);
    const [afterReserve, afterDebt, afterBalance] = await Promise.all([
      read(base, "reserves", [recipient]),
      read(base, "debt", [recipient]),
      base.client.getBalance({ address: recipient }),
    ]);
    const success = !target.error;
    const sample: CallbackMeasurement = {
      label,
      transactionHash: r.transactionHash,
      requestedGas,
      transactionGas: r.gasUsed,
      targetGas: BigInt(target.gasUsed),
      targetAvailableGas: BigInt(target.gas),
      success,
      targetError: target.error ?? null,
      providerReserveBefore: beforeReserve,
      providerReserveAfter: afterReserve,
      providerDebtBefore: beforeDebt,
      providerDebtAfter: afterDebt,
      contractBalanceBefore: beforeBalance,
      contractBalanceAfter: afterBalance,
      chargedWei:
        beforeReserve -
        afterReserve +
        beforeBalance -
        afterBalance +
        afterDebt -
        beforeDebt,
      receipt: r,
    };
    const { receipt: omitted, ...publicSample } = sample;
    measurements.push(publicSample);
    await writeFile(
      `${directory}/latest-progress.json`,
      stringify({
        completed: measurements.length,
        label,
        chargedWei:
          beforeReserve -
          afterReserve +
          (beforeBalance - afterBalance) +
          (afterDebt - beforeDebt),
      }) + "\n",
    );
    return sample;
  };
  console.log(
    `Actual Base proxy fork at block ${receipt.blockNumber}; selector ${selector}. Starting bounded-state gas matrix.`,
  );
  const initial = await measureGasMatrix(
    base,
    proxy,
    callbackSender,
    1_500_000n,
    deliver,
  );
  const peak = initial.callbacks.reduce(
    (max, s) => (s.targetGas > max ? s.targetGas : max),
    0n,
  );
  // Provider deductions plus EIP-150 and an explicit 50k unmeasured relay allowance.
  // The candidate must then pass the complete matrix through actual proxy bytecode.
  const candidate = round(
    (((peak * 130n + 99n) / 100n) * 64n + 62n) / 63n + extra + charge + 50_000n,
    10_000n,
  );
  assert.ok(
    candidate >= 100_000n && candidate <= 1_500_000n,
    "Measured callback requirement exceeds the provisional gas cap",
  );
  console.log(
    `Initial peak target gas ${peak}; replaying all cases at candidate callback gas ${candidate}.`,
  );
  const verified = await measureGasMatrix(
    base,
    proxy,
    callbackSender,
    candidate,
    deliver,
  );
  assert.ok(
    verified.callbacks.every(
      (s) => s.success && s.targetAvailableGas * 100n >= s.targetGas * 130n,
    ),
    "Actual proxy forwarding provides less than 30% execution headroom",
  );

  // Exercise the deployed provider's debt-first deposits and automatic payment,
  // without fabricating storage or submitting anything to the public network.
  const unfunded = await deployDualFixture(base, base, {
    proxy,
    callbackSender,
  });
  const refresh = encodeFunctionData({
    abi: (await artifact("SettlementExecutor")).abi,
    functionName: "refresh",
    args: [callbackSender, toHex(1n, { size: 32 })],
  });
  await deliver(
    unfunded,
    refresh,
    "actual provider: first unfunded callback accrues debt",
    candidate,
  );
  const debt = await read(base, "debt", [unfunded.m.base.executor]);
  assert.ok(debt > 1n);
  const blockedConfig = encodeAbiParameters(configType, [
    {
      chainId: 84532n,
      recipient: unfunded.m.base.executor as Address,
      gasLimit: candidate,
      payload: refresh,
    },
  ]);
  const blockedData = concat([
    selector,
    encodeAbiParameters(encoding, [version, blockedConfig]),
  ]);
  const queueSequence = await base.read(
    "ExitPulseQueue4626",
    unfunded.m.base.target as Address,
    "queueSequence",
  );
  const blocked = await base.raw(
    proxy,
    blockedData,
    tx.from,
    "actual provider: outstanding debt blocks delivery",
    { gas: candidate, gasPrice: 12_000_000n, allowRevert: true },
  );
  assert.equal(blocked.status, "reverted");
  await base.trace(
    blocked,
    "actual provider: outstanding debt blocks delivery",
  );
  assert.equal(
    await base.read(
      "ExitPulseQueue4626",
      unfunded.m.base.target as Address,
      "queueSequence",
    ),
    queueSequence,
  );
  assert.equal(await read(base, "debt", [unfunded.m.base.executor]), debt);
  const half = debt / 2n;
  await base.send(
    "IProviderAccounting",
    proxy,
    "depositTo",
    [unfunded.m.base.executor],
    owner,
    { value: half },
  );
  assert.equal(
    await read(base, "debt", [unfunded.m.base.executor]),
    debt - half,
  );
  assert.equal(await read(base, "reserves", [unfunded.m.base.executor]), 0n);
  const excess = 10n ** 15n;
  await base.send(
    "IProviderAccounting",
    proxy,
    "depositTo",
    [unfunded.m.base.executor],
    owner,
    { value: debt - half + excess },
  );
  assert.equal(await read(base, "debt", [unfunded.m.base.executor]), 0n);
  assert.equal(
    await read(base, "reserves", [unfunded.m.base.executor]),
    excess,
  );
  const native = await deployDualFixture(base, base, { proxy, callbackSender });
  await base.raw(
    native.m.base.executor as Address,
    "0x",
    owner,
    "fund automatic native payment",
    { value: 10n ** 18n },
  );
  const nativeBefore = await base.client.getBalance({
    address: native.m.base.executor as Address,
  });
  const nativeSample = await deliver(
    native,
    refresh,
    "actual provider: native balance automatic pay",
    candidate,
  );
  assert.equal(nativeSample.providerDebtAfter, 0n);
  assert.equal(nativeSample.providerReserveAfter, 0n);
  assert.ok(
    (await base.client.getBalance({
      address: native.m.base.executor as Address,
    })) < nativeBefore,
  );
  assert.ok(
    nativeSample.targetAvailableGas * 100n >= nativeSample.targetGas * 130n,
  );

  const providerFees = async (client: typeof remote, address: Address) => {
    const block = await client.getBlock({ blockTag: "latest" });
    const names = [
      "_extraGas",
      "_maxChargeGas",
      "_gasPriceCoeffPer1000",
    ] as const;
    const values = await Promise.all(
      names.map((functionName) =>
        client.readContract({
          address,
          abi: providerAbi,
          functionName,
          blockNumber: block.number,
        }),
      ),
    );
    return {
      chainId: await client.getChainId(),
      blockNumber: block.number,
      blockHash: block.hash,
      provider: address,
      providerCodeHash: keccak256(
        (await client.getCode({ address, blockNumber: block.number }))!,
      ),
      extraGas: values[0] as bigint,
      maxChargeGas: values[1] as bigint,
      coefficientPer1000: values[2] as bigint,
      gasPriceCapWei: (await client.getGasPrice()) * 2n,
    };
  };
  const [baseFees, lasnaFees] = await Promise.all([
    providerFees(remote, proxy),
    providerFees(lasnaRemote, "0x8888888888888888888888888888888888888888"),
  ]);
  assert.equal(baseFees.extraGas, extra);
  assert.equal(baseFees.maxChargeGas, charge);
  assert.equal(baseFees.coefficientPer1000, coefficient);
  const bill = (price: bigint, c: bigint, gas: bigint) =>
    (price * c * gas + 999n) / 1000n;
  const budget = {
    basis:
      "Conservative ten-sequence ceiling, not observed billing: per sequence allow 14 reactive transactions and 10 callbacks, including four settle attempts, six refreshes, facts and suspension ticks. Wallet transaction gas is separate.",
    sequences: 10,
    reactiveTransactionsPerSequence: 14,
    callbacksPerSequence: 10,
    reactiveTransactionGasCeiling: 900_000n,
    engineReserveWei:
      10n *
      14n *
      bill(
        lasnaFees.gasPriceCapWei,
        lasnaFees.coefficientPer1000,
        900_000n + lasnaFees.extraGas,
      ),
    executorReserveWei:
      10n *
      10n *
      bill(
        baseFees.gasPriceCapWei,
        baseFees.coefficientPer1000,
        candidate + baseFees.extraGas,
      ),
  };
  const pins = await pinProxyDependencies(
    directory,
    base,
    remote,
    proxy,
    receipt.blockNumber,
    verified.callbacks[0].transactionHash,
  );
  const balances = {
    address: ping.deployerAddress,
    baseWei: await remote.getBalance({ address: ping.deployerAddress }),
    lasnaWei: await lasnaRemote.getBalance({ address: ping.deployerAddress }),
  };
  const fundingReadiness = {
    balances,
    engineReserveShortfallWei:
      budget.engineReserveWei > balances.lasnaWei
        ? budget.engineReserveWei - balances.lasnaWei
        : 0n,
    executorReserveShortfallWei:
      budget.executorReserveWei > balances.baseWei
        ? budget.executorReserveWei - balances.baseWei
        : 0n,
    excludesDeploymentAndOperatorGas: true,
  };
  const policy = {
    ...pins,
    status: "base_proxy_fork_validated",
    checkedAt: new Date().toISOString(),
    callbackGas: candidate.toString(),
    maxSharesPerCallback: "1000000000",
    shareDecimals: 6,
    maxControllersPerCohort: 8,
    maxActiveCohorts: 8,
    minimumForwardedHeadroomPercent: 30,
    proxy,
    proxyCodeHash: forkCode,
    forkBlock: receipt.blockNumber.toString(),
    forkBlockHash: receipt.blockHash,
    recordedCallbackTx: tx.hash,
    recordedSelector: selector,
    parameters: {
      extraGas: extra.toString(),
      maxChargeGas: charge.toString(),
      coefficientPer1000: coefficient.toString(),
    },
    matrixCallbacks: verified.callbacks.length,
    sourceFixtures: ["LegacyVault4626Fixture", "PricedSource"],
    scope:
      "Pinned actual Base callback proxy bytecode on an isolated Anvil fork. No public broadcast or real Lasna execution gas claim.",
    evidenceDirectory: directory,
    recheckBeforeDeployment: true,
  };
  await Promise.all([
    writeFile(
      `${directory}/verification.json`,
      stringify({
        status: "passed",
        policy,
        initial,
        verified,
        providerPaymentChecks: {
          partialDepositClearsDebt: true,
          excessDepositCreditsReserve: true,
          automaticNativePayment: true,
          outstandingDebtBlocksDelivery: true,
        },
        providerFees: { base: baseFees, lasna: lasnaFees },
        budget,
        fundingReadiness,
        newPublicTransactions: 0,
        limitations: [
          "Anvil Base fork EVM execution; no live validator or network-latency result",
          "Local dual harness measures engine calls against a local system stub; real Lasna system gas remains a deployment gate",
          "Gas coverage is bounded to these source fixtures and the stated cohort limits",
          "Budget excludes deployment/operator wallet transaction gas and extra Base L1 data fees",
        ],
      }) + "\n",
    ),
    writeFile(
      `${directory}/callback-measurements.json`,
      stringify(measurements) + "\n",
    ),
    writeFile(
      `${directory}/report.md`,
      [
        "# Base proxy fork gas validation",
        "",
        `Pinned Base block ${receipt.blockNumber}; callback gas **${candidate}**. All ${verified.callbacks.length} replay cases have at least 30% target execution headroom. No public transaction was submitted.`,
        "",
        "| Callback case | Target gas | Forwarded gas | Transaction gas |",
        "|---|---:|---:|---:|",
        ...verified.callbacks.map(
          (s) =>
            `| ${s.label} | ${s.targetGas} | ${s.targetAvailableGas} | ${s.transactionGas} |`,
        ),
        "",
        `Maximum claim gas: ${verified.claims.reduce((n, c) => (c.gas > n ? c.gas : n), 0n)}. The matrix includes eight members, eight active cohorts, seven final-dust writes, cold storage, late FIFO scans, and seven-entry retirement compaction.`,
        "",
        `Ten-sequence conservative reserve ceilings: engine ${budget.engineReserveWei} wei lREACT; executor ${budget.executorReserveWei} wei Base ETH. Current engine reserve shortfall against the deployer wallet: ${fundingReadiness.engineReserveShortfallWei} wei. Deployment/operator gas and additional Base L1 data fees are separate.`,
        "",
        "The router, delegate implementation, dispatch slot, provider fee settings and compiled creation-bytecode hashes are pinned in verification.json. Recheck them before deployment with pnpm gas:policy-check. Other source vaults need new measurements.",
        "",
        "Debt-first deposits, blocked indebted delivery, and automatic native payment were exercised through actual forked provider bytecode. Actual Lasna system gas/billing and full live settlement remain deployment gates; this run provides no network-latency result.",
        "",
        "Gas deductions and provider semantics were checked against [the official economy documentation](https://dev.reactive.network/economy). Raw receipts and call traces are retained beside this report.",
        "",
      ].join("\n"),
    ),
    writeFile("deployments/legacy-gas-policy.json", stringify(policy) + "\n"),
  ]);
  console.log(
    `Passed actual-proxy replay: ${verified.callbacks.length} cases, callback gas ${candidate}, >=30% forwarded execution headroom. ${directory}/verification.json`,
  );
} catch (error) {
  await writeFile(
    `${directory}/failure.json`,
    stringify({
      status: "failed",
      error:
        error instanceof Error ? error.message : "Proxy gas validation failed",
    }) + "\n",
  );
  throw error;
} finally {
  await node?.stop();
}

function decodeFunctionDataForPing(payload: Hex) {
  const call = decodeFunctionData({ abi: OmniPingReceiverAbi, data: payload });
  if (call.functionName !== "acknowledge")
    throw new Error(
      "Recorded public transaction is not the saved ping acknowledgment",
    );
  return call.args;
}
