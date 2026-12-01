import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import { open, readFile, writeFile, unlink } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
} from "viem";
import type { Abi, Address, Hash, Hex, TransactionReceipt } from "viem";
import { stringify } from "../packages/shared/src/units";

const artifacts = new Map<
  string,
  Promise<{
    abi: Abi;
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
  }>
>();
export function artifact(name: string) {
  if (!artifacts.has(name)) {
    const source = name.startsWith("Local")
      ? "LocalTransport"
      : name === "PricedSource"
        ? "VariablePrice.t"
        : name;
    artifacts.set(
      name,
      readFile(`contracts/out/${source}.sol/${name}.json`, "utf8").then(
        JSON.parse,
      ),
    );
  }
  return artifacts.get(name)!;
}
export interface CallFrame {
  type?: string;
  to?: Address;
  input?: Hex;
  gas?: Hex;
  gasUsed?: Hex;
  error?: string;
  calls?: CallFrame[];
}
export function findFrame(
  frame: CallFrame,
  target: Address,
  selector?: string,
): CallFrame | undefined {
  if (
    frame.to?.toLowerCase() === target.toLowerCase() &&
    (!selector || frame.input?.startsWith(selector))
  )
    return frame;
  for (const call of frame.calls ?? []) {
    const match = findFrame(call, target, selector);
    if (match) return match;
  }
}
export class LocalChain {
  readonly client;
  readonly wallet;
  readonly receipts: { label: string; receipt: TransactionReceipt }[] = [];
  constructor(
    readonly name: string,
    readonly chainId: number,
    readonly url: string,
    readonly directory: string,
  ) {
    const u = new URL(url);
    if (
      u.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ||
      u.username ||
      u.password
    )
      throw new Error("Local chain URL must be a plain loopback HTTP endpoint");
    const chain = defineChain({
      id: chainId,
      name: `Local ${name}`,
      nativeCurrency: { name: "Local test Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [url] } },
    });
    this.client = createPublicClient({
      chain,
      transport: http(url, { timeout: 10_000, retryCount: 0 }),
      pollingInterval: 25,
    });
    this.wallet = createWalletClient({
      chain,
      transport: http(url, { timeout: 10_000, retryCount: 0 }),
      pollingInterval: 25,
    });
  }
  async rpc(method: string, params: unknown[] = []): Promise<any> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await response.json();
    if (data.error)
      throw new Error(`${this.name} ${method}: ${data.error.message}`);
    return data.result;
  }
  async validate() {
    await this.rpc("anvil_nodeInfo");
    if ((await this.client.getChainId()) !== this.chainId)
      throw new Error(`${this.name}: local chain ID mismatch`);
  }
  async accounts() {
    await this.validate();
    return this.wallet.getAddresses();
  }
  async record(hash: Hash, label: string, allowRevert = false) {
    await writeFile(
      `${this.directory}/${this.name}-pending.json`,
      stringify({ hash, label }) + "\n",
    );
    // Direct bounded receipt polling avoids a watchBlockNumber replacement
    // watcher waiting indefinitely on a paused/fixed-time fork.
    let receipt: TransactionReceipt | undefined;
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      try {
        receipt = await this.client.getTransactionReceipt({ hash });
        break;
      } catch (error) {
        if ((error as Error).name !== "TransactionReceiptNotFoundError")
          throw error;
      }
      await delay(25);
    }
    if (!receipt)
      throw new Error(`${this.name}: local receipt wait timed out: ${hash}`);
    this.receipts.push({ label, receipt });
    await writeFile(
      `${this.directory}/receipts/${this.name}-${hash}.json`,
      stringify(receipt) + "\n",
    );
    await unlink(`${this.directory}/${this.name}-pending.json`);
    if (receipt.status !== "success" && !allowRevert) {
      await this.trace(receipt, `unexpected revert: ${label}`);
      throw new Error(`${this.name}: ${label} reverted`);
    }
    return receipt;
  }
  async deploy(name: string, args: unknown[], account: Address) {
    await this.validate();
    const a = await artifact(name);
    const hash = await this.wallet.deployContract({
      abi: a.abi,
      bytecode: a.bytecode.object,
      args,
      account,
    });
    const receipt = await this.record(hash, `deploy ${name}`);
    if (!receipt.contractAddress)
      throw new Error(`${name}: missing created address`);
    return { address: receipt.contractAddress, receipt };
  }
  async send(
    name: string,
    address: Address,
    functionName: string,
    args: unknown[],
    account: Address,
    options: { value?: bigint; gas?: bigint; label?: string } = {},
  ) {
    await this.validate();
    const a = await artifact(name);
    return this.record(
      await this.wallet.writeContract({
        address,
        abi: a.abi,
        functionName,
        args,
        account,
        value: options.value,
        gas: options.gas,
      }),
      options.label ?? `${name}.${functionName}`,
    );
  }
  async raw(
    to: Address,
    data: Hex,
    account: Address,
    label: string,
    options: {
      value?: bigint;
      gas?: bigint;
      gasPrice?: bigint;
      allowRevert?: boolean;
    } = {},
  ) {
    await this.validate();
    return this.record(
      await this.wallet.sendTransaction({
        to,
        data,
        account,
        value: options.value,
        gas: options.gas,
        gasPrice: options.gasPrice,
        type: "legacy",
      }),
      label,
      options.allowRevert,
    );
  }
  async read(
    name: string,
    address: Address,
    functionName: string,
    args: unknown[] = [],
  ): Promise<any> {
    return this.client.readContract({
      address,
      abi: (await artifact(name)).abi,
      functionName,
      args,
    });
  }
  async trace(receipt: TransactionReceipt, label: string): Promise<CallFrame> {
    const trace = await this.rpc("debug_traceTransaction", [
      receipt.transactionHash,
      { tracer: "callTracer" },
    ]);
    await writeFile(
      `${this.directory}/traces/${this.name}-${receipt.transactionHash}.json`,
      stringify({ label, trace }) + "\n",
    );
    return trace;
  }
  async advance(seconds: number) {
    const before = await this.client.getBlock({ blockTag: "latest" });
    await this.rpc("anvil_setBlockTimestampInterval", [seconds]);
    await this.rpc("evm_mine");
    await this.rpc("anvil_setBlockTimestampInterval", [0]);
    const after = await this.client.getBlock({ blockTag: "latest" });
    if (after.timestamp < before.timestamp + BigInt(seconds))
      throw new Error("Local clock did not advance as requested");
  }
}
async function portInUse(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(true);
    });
  });
}
export async function startLocalNode(
  name: string,
  chainId: number,
  port: number,
  directory: string,
  forkBlock?: bigint,
  gasPrice?: bigint,
) {
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    (await portInUse(port))
  )
    throw new Error(`${name}: requested local port unavailable`);
  const log = await open(`${directory}/${name}-anvil.log`, "w");
  const args = [
    "--chain-id",
    String(chainId),
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--quiet",
  ];
  if (gasPrice !== undefined) args.push("--gas-price", String(gasPrice), "--base-fee", "0", "--disable-min-priority-fee");
  if (forkBlock !== undefined)
    args.push(
      "--fork-url",
      "https://sepolia.base.org",
      "--fork-block-number",
      String(forkBlock),
      "--fork-header",
      "User-Agent: ExitPulse/0.1",
      "--timeout",
      "15000",
      "--retries",
      "1",
    );
  const child: ChildProcess = spawn("anvil", args, {
    stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env, RUST_LOG: "error" },
  });
  let spawnError: Error | undefined;
  child.on("error", (error) => {
    spawnError = error;
  });
  const exitCleanup = () => {
    if (child.exitCode === null && child.signalCode === null && child.pid)
      child.kill("SIGTERM");
  };
  process.once("exit", exitCleanup);
  const chain = new LocalChain(
    name,
    chainId,
    `http://127.0.0.1:${port}`,
    directory,
  );
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.removeListener("exit", exitCleanup);
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill("SIGTERM");
      for (
        let n = 0;
        n < 40 && child.exitCode === null && child.signalCode === null;
        n++
      )
        await delay(50);
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }
    await log.close();
  };
  try {
    let ready = false;
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null)
        throw (
          spawnError ??
          new Error(
            `${name}: Anvil exited during startup; inspect its retained log`,
          )
        );
      try {
        await chain.validate();
        ready = true;
        break;
      } catch {
        await delay(100);
      }
    }
    if (!ready) throw new Error(`${name}: Anvil startup timed out`);
    await chain.rpc("anvil_setBlockTimestampInterval", [0]);
    return { chain, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
