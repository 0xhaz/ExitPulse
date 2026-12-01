import { describe, expect, it } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
} from "viem";
import type { Address, Hash, Hex } from "viem";
import manifest from "../../../deployments/legacy.base-sepolia-lasna.json";
import { ExitPulseQueue4626Abi } from "../../shared/src/abi/ExitPulseQueue4626";
import { createExitPulseSdk, getExitPulseLinks } from "./index";
import type { ExitPulseReadClient } from "./index";

const owner = "0x54812efcB8633224EdC32a268A7D580E0aBfB9Ae" as Address;
const receiver = "0x1111111111111111111111111111111111111111" as Address;
const blockHash = `0x${"aa".repeat(32)}` as Hash;
class Client implements ExitPulseReadClient {
  chainId = 84532;
  shares = 100_000_000n;
  allowance = 100_000_000n;
  claimable = 25_000_000n;
  mismatch = "";
  missingCode = false;
  reorg = false;
  simulationError = false;
  calls: { account: Address; to: Address; data: Hex; value: bigint }[] = [];
  async getChainId() {
    return this.chainId;
  }
  async getBlock(args: { blockTag: "latest" } | { blockNumber: bigint }) {
    return {
      number: 1n,
      hash:
        this.reorg && "blockNumber" in args
          ? (`0x${"bb".repeat(32)}` as Hash)
          : blockHash,
    };
  }
  async getCode(): Promise<Hex | undefined> {
    return this.missingCode ? "0x" : "0x6000";
  }
  async readContract(
    args: Parameters<ExitPulseReadClient["readContract"]>[0],
  ): Promise<unknown> {
    const name = args.functionName;
    if (name === this.mismatch) return name === "requestLot" ? 1n : receiver;
    const values: Record<string, unknown> = {
      asset: manifest.base.asset,
      underlyingVault: manifest.base.sourceVault,
      executor: manifest.base.executor,
      signal: manifest.base.signalAdapter,
      target: manifest.base.target,
      source: manifest.base.sourceVault,
      _SERVICE_PROVIDER: manifest.base.callbackProxy,
      _CALLBACK_SENDER: manifest.lasna.engine,
      decimals: 6,
      shareDecimals: 6,
      assetDecimals: 6,
      requestLot: 1_000_000n,
      minAssetPerShareRay: 10n ** 27n,
      maxSharesPerCallback: 1_000_000_000n,
      balanceOf: this.shares,
      allowance: this.allowance,
      requestedShares: 100_000_000n,
      pendingShares: 75_000_000n,
      claimableAssets: this.claimable,
      paidAssets: 0n,
      headEpoch: 2n,
      trackedEscrowShares: 75_000_000n,
      reservedAssets: this.claimable,
      maxExecutableShares: 0n,
      requestsPaused: false,
      settlementPaused: false,
    };
    if (!(name in values)) throw new Error(`Unexpected read ${name}`);
    return values[name];
  }
  async call(
    args: Parameters<ExitPulseReadClient["call"]>[0],
  ): Promise<unknown> {
    this.calls.push(args);
    if (this.simulationError) throw new Error("Contract simulation reverted");
    return { data: "0x" };
  }
}
const setup = () => {
  const client = new Client();
  return {
    client,
    sdk: createExitPulseSdk({ deployment: manifest, publicClient: client }),
  };
};

describe("ExitPulse SDK verification and preparation", () => {
  it("rejects mainnet and incomplete manifests before preparation", () => {
    const client = new Client();
    expect(() =>
      createExitPulseSdk({
        deployment: { ...manifest, base: { ...manifest.base, chainId: 8453 } },
        publicClient: client,
      }),
    ).toThrow();
    expect(() =>
      createExitPulseSdk({ deployment: {}, publicClient: client }),
    ).toThrow();
    expect(() =>
      createExitPulseSdk({
        deployment: {
          ...manifest,
          base: { ...manifest.base, callbackProxy: receiver },
        },
        publicClient: client,
      }),
    ).toThrow(/relationship/);
    expect(client.calls).toHaveLength(0);
  });
  it("verifies identities and parameters at a rechecked block", async () => {
    const { sdk } = setup();
    await expect(sdk.verifyDeployment()).resolves.toMatchObject({
      blockNumber: 1n,
      blockHash,
      chainId: 84532,
      queue: manifest.base.target,
    });
  });
  it("rejects wrong RPC chain without simulating", async () => {
    const { sdk, client } = setup();
    client.chainId = 1;
    await expect(sdk.prepareApproval(owner, 1_000_000n)).rejects.toThrow(
      /chain mismatch/,
    );
    expect(client.calls).toHaveLength(0);
  });
  it("rejects missing code, wiring, units and changed verification ancestry", async () => {
    for (const scenario of [
      "code",
      "underlyingVault",
      "_CALLBACK_SENDER",
      "requestLot",
      "reorg",
    ]) {
      const { sdk, client } = setup();
      if (scenario === "code") client.missingCode = true;
      else if (scenario === "reorg") client.reorg = true;
      else client.mismatch = scenario;
      await expect(sdk.prepareApproval(owner, 1_000_000n)).rejects.toThrow();
      expect(client.calls).toHaveLength(0);
    }
  });
  it("prepares exact approval calldata to the source and queue spender", async () => {
    const { sdk, client } = setup();
    const tx = await sdk.prepareApproval(owner, 10_000_000n);
    expect(tx).toMatchObject({
      account: owner,
      to: manifest.base.sourceVault,
      chainId: 84532,
      value: 0n,
    });
    const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data });
    expect(decoded.functionName).toBe("approve");
    expect(String(decoded.args?.[0]).toLowerCase()).toBe(
      manifest.base.target.toLowerCase(),
    );
    expect(decoded.args?.[1]).toBe(10_000_000n);
    expect(client.calls).toHaveLength(1);
  });
  it("does not prepare a request until allowance is sufficient", async () => {
    const { sdk, client } = setup();
    client.allowance = 0n;
    await expect(sdk.prepareRequestExit(owner, 1_000_000n)).rejects.toThrow(
      /approval/,
    );
    expect(client.calls).toHaveLength(0);
  });
  it("validates whole shares, positive amounts, balance, decimals and uint256 bounds", async () => {
    const { sdk, client } = setup();
    expect(sdk.parseShares("10", client.shares)).toBe(10_000_000n);
    for (const text of ["0", "1.5", "101", "-1", "1e6", "1.0000001"])
      expect(() => sdk.parseShares(text, client.shares)).toThrow();
    for (const shares of [0n, -1n, 1n, 101_000_000n, 2n ** 256n])
      await expect(sdk.prepareRequestExit(owner, shares)).rejects.toThrow();
    expect(client.calls).toHaveLength(0);
  });
  it("prepares request calldata for the caller and fixed policy zero", async () => {
    const { sdk } = setup();
    const tx = await sdk.prepareRequestExit(owner, 10_000_000n);
    const decoded = decodeFunctionData({
      abi: ExitPulseQueue4626Abi,
      data: tx.data,
    });
    expect(decoded.functionName).toBe("requestExit");
    expect(decoded.args?.[0]).toBe(10_000_000n);
    expect(String(decoded.args?.[1]).toLowerCase()).toBe(owner.toLowerCase());
    expect(decoded.args?.[2]).toBe(0);
    expect(tx.to).toBe(manifest.base.target);
  });
  it("reads historical positions and prepares the actual claimable amount", async () => {
    const { sdk } = setup();
    await expect(sdk.getPosition(owner, 1n)).resolves.toMatchObject({
      pendingShares: 75_000_000n,
      claimableAssets: 25_000_000n,
    });
    const tx = await sdk.prepareClaim(owner, 1n, { receiver });
    const decoded = decodeFunctionData({
      abi: ExitPulseQueue4626Abi,
      data: tx.data,
    });
    expect(decoded.functionName).toBe("claimAssets");
    expect(decoded.args).toEqual([1n, 25_000_000n, receiver]);
  });
  it("decodes the actual request epoch only from one matching queue event", () => {
    const { sdk } = setup();
    const log = {
      address: manifest.base.target as Address,
      topics: encodeEventTopics({
        abi: ExitPulseQueue4626Abi,
        eventName: "ExitRequested",
        args: { epoch: 7n, controller: owner, sender: owner },
      }) as Hex[],
      data: encodeAbiParameters([{ type: "uint256" }], [10_000_000n]),
    };
    expect(sdk.getRequestEpoch({ status: "success", logs: [log] }, owner)).toBe(
      7n,
    );
    expect(
      sdk.getRequestEpoch(
        { status: "success", logs: [{ ...log, address: receiver }, log] },
        owner,
      ),
    ).toBe(7n);
    for (const logs of [
      [],
      [{ ...log, address: receiver }],
      [log, log],
      [{ ...log, data: "0x" as Hex }],
      [{ ...log, data: encodeAbiParameters([{ type: "uint256" }], [0n]) }],
    ])
      expect(() =>
        sdk.getRequestEpoch({ status: "success", logs }, owner),
      ).toThrow();
    expect(() =>
      sdk.getRequestEpoch({ status: "reverted", logs: [log] }, owner),
    ).toThrow(/did not succeed/);
    expect(() =>
      sdk.getRequestEpoch({ status: "success", logs: [log] }, receiver),
    ).toThrow();
    const wrongSender = {
      ...log,
      topics: encodeEventTopics({
        abi: ExitPulseQueue4626Abi,
        eventName: "ExitRequested",
        args: { epoch: 7n, controller: owner, sender: receiver },
      }) as Hex[],
    };
    expect(() =>
      sdk.getRequestEpoch({ status: "success", logs: [wrongSender] }, owner),
    ).toThrow();
  });
  it("rejects zero, excessive, invalid receiver and unknown empty claims", async () => {
    const { sdk, client } = setup();
    await expect(
      sdk.prepareClaim(owner, 1n, { assets: 26_000_000n }),
    ).rejects.toThrow(/exceeds/);
    await expect(sdk.prepareClaim(owner, 1n, { assets: 0n })).rejects.toThrow();
    await expect(sdk.prepareClaim(owner, 0n)).rejects.toThrow();
    await expect(
      sdk.prepareClaim(owner, 1n, { receiver: `0x${"0".repeat(40)}` }),
    ).rejects.toThrow(/nonzero/);
    client.claimable = 0n;
    await expect(sdk.prepareClaim(owner, 1n)).rejects.toThrow(/No assets/);
    expect(client.calls).toHaveLength(0);
  });
  it("propagates contract simulation failures without returning a transaction", async () => {
    const { sdk, client } = setup();
    client.simulationError = true;
    await expect(sdk.prepareSeal(owner, 2n)).rejects.toThrow(
      /simulation reverted/,
    );
    expect(client.calls).toHaveLength(1);
  });
  it("copies configuration so caller mutation cannot retarget transactions", async () => {
    const source = structuredClone(manifest);
    const client = new Client();
    const sdk = createExitPulseSdk({
      deployment: source,
      publicClient: client,
    });
    source.base.target = receiver;
    expect(sdk.deployment.base.target).toBe(manifest.base.target);
    expect(Object.isFrozen(sdk.deployment.base)).toBe(true);
  });
  it("reads queue capacity and pauses without converting units to number", async () => {
    await expect(setup().sdk.getQueueState()).resolves.toEqual({
      headEpoch: 2n,
      escrowShares: 75_000_000n,
      reservedAssets: 25_000_000n,
      executableShares: 0n,
      requestsPaused: false,
      settlementPaused: false,
    });
  });
  it("builds configured-app links and rejects unsafe origins and command IDs", () => {
    expect(getExitPulseLinks("https://example.com/old?x=1", blockHash)).toEqual(
      {
        app: "https://example.com/app",
        exits: "https://example.com/exits",
        sdk: "https://example.com/sdk",
        trace: `https://example.com/trace/${blockHash}`,
      },
    );
    for (const url of [
      "javascript:alert(1)",
      "https://user:password@example.com",
    ])
      expect(() => getExitPulseLinks(url)).toThrow();
    expect(() =>
      getExitPulseLinks("https://example.com", "0xbad" as Hash),
    ).toThrow();
  });
});
