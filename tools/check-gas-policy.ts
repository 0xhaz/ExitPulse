import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createPublicClient, http, keccak256 } from "viem";
import { IProviderAccountingAbi } from "../packages/shared/src/abi/IProviderAccounting";
import { stringify } from "../packages/shared/src/units";
import { loadGasPolicy } from "./gas-policy";
const policy = await loadGasPolicy();
const client = createPublicClient({
  transport: http("https://sepolia.base.org", {
    timeout: 15_000,
    retryCount: 0,
  }),
});
assert.equal(await client.getChainId(), 84532);
const block = await client.getBlock({ blockTag: "latest" });
for (const pin of [
  { address: policy.proxy, codeHash: policy.proxyCodeHash },
  ...policy.dependencies.delegates,
]) {
  assert.equal(
    keccak256(
      (await client.getCode({
        address: pin.address,
        blockNumber: block.number,
      }))!,
    ),
    pin.codeHash,
    "Proxy code dependency changed since gas validation",
  );
}
for (const pin of policy.dependencies.dispatchSlots)
  assert.equal(
    await client.getStorageAt({
      address: policy.proxy,
      slot: pin.slot,
      blockNumber: block.number,
    }),
    pin.value,
    "Proxy dispatch binding changed since gas validation",
  );
for (const [functionName, expected] of [
  ["_extraGas", policy.parameters.extraGas],
  ["_maxChargeGas", policy.parameters.maxChargeGas],
  ["_gasPriceCoeffPer1000", policy.parameters.coefficientPer1000],
] as const) {
  assert.equal(
    await client.readContract({
      address: policy.proxy,
      abi: IProviderAccountingAbi,
      functionName,
      blockNumber: block.number,
    }),
    BigInt(expected),
    "Proxy gas/fee parameters changed since validation",
  );
}
assert.equal(
  (await client.getBlock({ blockNumber: block.number })).hash,
  block.hash,
);
await writeFile(
  "evidence/gas-policy-preflight.json",
  stringify({
    checkedAt: new Date().toISOString(),
    status: "pins_match",
    callbackGas: policy.callbackGas,
    blockNumber: block.number,
    blockHash: block.hash,
    newPublicTransactions: 0,
    scope:
      "Compiled artifact hashes and current Base proxy router, delegate code, dispatch slots and fee parameters only; this is not a funded full-protocol activation attestation.",
  }) + "\n",
);
console.log(
  `Gas policy ${policy.callbackGas} matches compiled contracts and current Base proxy dependencies/configuration. No transaction sent.`,
);
