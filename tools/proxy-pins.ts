import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { keccak256, toHex } from "viem";
import type { Address, Hex, PublicClient } from "viem";
import { stringify } from "../packages/shared/src/units";
import { artifact } from "./local-chain";
import type { LocalChain, CallFrame } from "./local-chain";

export async function pinProxyDependencies(
  directory: string,
  base: LocalChain,
  remote: PublicClient,
  proxy: Address,
  forkBlock: bigint,
  sampleHash: Hex,
) {
  const addresses = new Set<Address>();
  function collect(call: CallFrame) {
    if (call.type === "DELEGATECALL" && call.to) addresses.add(call.to);
    for (const c of call.calls ?? []) collect(c);
  }
  for (const file of await readdir(`${directory}/traces`))
    collect(
      JSON.parse(await readFile(`${directory}/traces/${file}`, "utf8")).trace,
    );
  const head = await remote.getBlock({ blockTag: "latest" });
  const delegates = await Promise.all(
    [...addresses].map(async (address) => {
      const code = (await base.client.getCode({ address }))!;
      assert.ok(code && code !== "0x");
      const codeHash = keccak256(code);
      assert.equal(
        keccak256(
          (await remote.getCode({ address, blockNumber: head.number }))!,
        ),
        codeHash,
        "Proxy implementation code changed",
      );
      return { address, codeHash };
    }),
  );
  // Anvil does not retain opcode steps unless started with --steps-tracing.
  // Read PUSH32 constants from router runtime and verify which storage value
  // equals the delegate implementation actually observed in the call traces.
  const routerCode = (await base.client.getCode({ address: proxy }))!;
  const bytes = routerCode.slice(2);
  const slots: Hex[] = [];
  for (let offset = 0; offset < bytes.length / 2;) {
    const op = parseInt(bytes.slice(offset * 2, offset * 2 + 2), 16);
    offset++;
    if (op >= 0x60 && op <= 0x7f) {
      const size = op - 0x5f;
      if (size === 32 && offset * 2 + 64 <= bytes.length)
        slots.push(`0x${bytes.slice(offset * 2, offset * 2 + 64)}`);
      offset += size;
    }
  }
  const dispatchSlots: { slot: Hex; value: Hex }[] = [];
  const mask = (1n << 160n) - 1n;
  for (const slot of slots) {
    const value =
      (await remote.getStorageAt({
        address: proxy,
        slot: slot as Hex,
        blockNumber: forkBlock,
      })) ?? toHex(0n, { size: 32 });
    if (delegates.some((p) => (BigInt(value) & mask) === BigInt(p.address))) {
      assert.equal(
        await remote.getStorageAt({
          address: proxy,
          slot: slot as Hex,
          blockNumber: head.number,
        }),
        value,
        "Proxy implementation dispatch pointer changed",
      );
      dispatchSlots.push({ slot: slot as Hex, value });
    }
  }
  await writeFile(
    `${directory}/dispatch-probe.json`,
    stringify({
      slots,
      delegates,
      dispatchSlots,
      routerCodeBytes: (routerCode.length - 2) / 2,
    }) + "\n",
  );
  assert.ok(
    delegates.length > 0 &&
      (dispatchSlots.length > 0 ||
        delegates.every((p) =>
          routerCode.toLowerCase().includes(p.address.slice(2).toLowerCase()),
        )),
    "Could not pin proxy implementation dispatch binding",
  );
  const dependencies = {
    checkedAtBlock: head.number,
    checkedAtBlockHash: head.hash,
    delegates,
    dispatchSlots,
    binding: dispatchSlots.length ? "storage_slots" : "router_runtime_code",
  };
  const sourceBytecodeHashes = Object.fromEntries(
    await Promise.all(
      [
        "ExitPulseQueue4626",
        "SettlementExecutor",
        "LiquiditySignalAdapter",
        "LegacyVault4626Fixture",
        "PricedSource",
        "ExitPulseReactive",
      ].map(async (name) => [
        name,
        keccak256((await artifact(name)).bytecode.object),
      ]),
    ),
  );
  await writeFile(
    `${directory}/proxy-dependencies.json`,
    stringify(dependencies) + "\n",
  );
  return { dependencies, sourceBytecodeHashes };
}
