import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useAccount,
  useSendTransaction,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { formatEther, parseUnits } from "viem";
import type { Address } from "viem";
import {
  readFunding,
  fundingHealth,
  IProviderAccountingAbi,
  ExitPulseReactiveAbi,
  SettlementExecutorAbi,
  ExitPulseQueue4626Abi,
  LiquiditySignalAdapterAbi,
} from "@exitpulse/shared";
import type {
  Deployment,
  ProviderFunding,
  EngineFunding,
} from "@exitpulse/shared";
import { baseClient } from "./clients";
import { engineClient, useBaseFunding, useEngineFunding } from "./useTelemetry";

export function FundingPanel({ m }: { m: Deployment }) {
  // Independent queries keep Base inspection and claims usable during a Lasna outage.
  const base = useBaseFunding(m);
  const engine = useEngineFunding(m);
  return (
    <section className="telemetry-section" aria-label="Automation funding">
      <div className="panel-heading">
        <div>
          <h2>Automation funding</h2>
          <p>
            Provider reserves, contract native balances, and debt are separate
            from user assets.
          </p>
        </div>
      </div>
      <div className="funding-grid">
        <FundingCard m={m} network="base" query={base} />
        <FundingCard
          m={m}
          network="lasna"
          query={engine}
          executorDebt={base.data?.debt}
          executorUnavailable={base.isError || !base.data}
        />
      </div>
      <p className="telemetry-note">
        Check reserves against the recovery budget. Actual network costs for ten
        recovery sequences still need measurement. After funding, clear provider
        debt and resume automation to request fresh snapshots. A deposit does
        not replay missed events.
      </p>
    </section>
  );
}
type FundingQuery =
  ReturnType<typeof useBaseFunding> | ReturnType<typeof useEngineFunding>;
function FundingCard({
  m,
  network,
  query,
  executorDebt,
  executorUnavailable,
}: {
  m: Deployment;
  network: "base" | "lasna";
  query: FundingQuery;
  executorDebt?: bigint;
  executorUnavailable?: boolean;
}) {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const cache = useQueryClient();
  const [value, setValue] = useState(network === "base" ? "0.001" : "0.1");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const data = query.data;
  const state =
    network === "lasna" ? (data as EngineFunding | undefined) : undefined;
  const expectedChain = m[network].chainId;
  const client = network === "base" ? baseClient : engineClient(m);
  const title =
    network === "base"
      ? "Base executor"
      : m.environment === "local"
        ? "Engine · local EVM"
        : "Lasna engine";
  const symbol =
    network === "base" || m.environment === "local" ? "ETH" : "lREACT";
  const disabled =
    !address || chainId !== expectedChain || !data || query.isError || !!busy;
  const cooldown = !!state && state.timestamp < state.lastResume + 60n;
  async function act(
    label: string,
    operation: (
      fresh: ProviderFunding | EngineFunding,
    ) => Promise<`0x${string}`>,
  ) {
    setError("");
    setMessage("");
    setBusy(label);
    try {
      if (!address || chainId !== expectedChain)
        throw new Error(`Connect a wallet on chain ${expectedChain} first.`);
      const fresh = await query.refetch();
      if (fresh.isError || !fresh.data)
        throw new Error(
          "Fresh funding and identity checks failed. No transaction was sent.",
        );
      const hash = await operation(fresh.data);
      setBusy("Waiting for confirmation");
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success")
        throw new Error("Transaction reverted.");
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["funding"] }),
        cache.invalidateQueries({ queryKey: ["history"] }),
        cache.invalidateQueries({ queryKey: ["chain-state"] }),
      ]);
      setMessage(`${label} confirmed · ${hash.slice(0, 12)}…`);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message.split("\n")[0]
          : "Wallet action failed.",
      );
    } finally {
      setBusy("");
    }
  }
  const contract = {
    address:
      data?.recipient ??
      ((network === "base" ? m.base.executor : m.lasna.engine) as Address),
    abi: network === "base" ? SettlementExecutorAbi : ExitPulseReactiveAbi,
    chainId: expectedChain,
    account: address,
  };
  return (
    <article className="panel funding-card" aria-label={title}>
      <header>
        <h3>{title}</h3>
        <span className="evidence-status">
          {query.isError
            ? "RPC unavailable"
            : !data
              ? "Loading"
              : query.isFetching
                ? "Refreshing"
                : "Snapshot available"}
        </span>
      </header>
      {query.isError && (
        <p className="telemetry-error" role="status">
          Funding or identity checks unavailable. Cached values may be stale.
          Actions disabled.
        </p>
      )}
      {!data && !query.isError && (
        <p className="telemetry-note">Reading provider accounting…</p>
      )}
      {data && (
        <>
          <p className={data.debt > 0n ? "telemetry-error" : "telemetry-note"}>
            {fundingHealth(data)}
          </p>
          <dl className="funding-values">
            <div>
              <dt>Provider reserve</dt>
              <dd>
                {formatEther(data.reserve)} <small>{symbol}</small>
              </dd>
            </div>
            <div>
              <dt>Provider debt</dt>
              <dd>
                {formatEther(data.debt)} <small>{symbol}</small>
              </dd>
            </div>
            <div>
              <dt>Contract native balance</dt>
              <dd>
                {formatEther(data.nativeBalance)} <small>{symbol}</small>
              </dd>
            </div>
          </dl>
          <details>
            <summary>Provider and gas configuration</summary>
            <dl className="funding-values small-values">
              <div>
                <dt>Recipient</dt>
                <dd className="break-address">{data.recipient}</dd>
              </div>
              <div>
                <dt>Fixed provider</dt>
                <dd className="break-address">{data.provider}</dd>
              </div>
              <div>
                <dt>Extra gas</dt>
                <dd>{data.extraGas.toString()}</dd>
              </div>
              <div>
                <dt>Maximum charge gas</dt>
                <dd>{data.maxChargeGas.toString()}</dd>
              </div>
              <div>
                <dt>Gas coefficient / 1000</dt>
                <dd>{data.gasPriceCoeffPer1000.toString()}</dd>
              </div>
            </dl>
          </details>
          <p className="telemetry-note">
            Snapshot block {data.blockNumber.toString()} ·{" "}
            {query.isError ? "stale" : "included"}
          </p>
          {state && (
            <dl className="funding-values engine-status">
              <div>
                <dt>Recovery</dt>
                <dd>
                  {!state.activated
                    ? "Not activated"
                    : state.suspended
                      ? "Suspended"
                      : state.inFlight
                        ? "Awaiting acknowledgment"
                        : "Watching snapshots"}
                </dd>
              </div>
              <div>
                <dt>Cron</dt>
                <dd>{state.cronEnabled ? "Subscribed" : "Unsubscribed"}</dd>
              </div>
              <div>
                <dt>Retries / refreshes</dt>
                <dd>
                  {state.retries.toString()} / {state.refreshes.toString()}
                </dd>
              </div>
              <div>
                <dt>Queue / liquidity sequence</dt>
                <dd>
                  {state.queueSeq.toString()} / {state.liquiditySeq.toString()}
                </dd>
              </div>
              <div>
                <dt>Required post-ACK sequences</dt>
                <dd>
                  {state.requiredQueueSeq.toString()} /{" "}
                  {state.requiredLiquiditySeq.toString()}
                </dd>
              </div>
            </dl>
          )}
          {!address && (
            <p className="telemetry-note">
              Connect a wallet to fund or recover automation.
            </p>
          )}
          {address && chainId !== expectedChain && (
            <button
              className="secondary-button"
              onClick={() =>
                void switchChainAsync({ chainId: expectedChain }).catch(() =>
                  setError("Network switch was declined or unavailable."),
                )
              }
            >
              Switch to{" "}
              {network === "base"
                ? "Base Sepolia"
                : m.environment === "local"
                  ? "local EVM"
                  : "Lasna"}
            </button>
          )}
          <div className="funding-actions">
            <label>
              Reserve deposit ({symbol})
              <input
                aria-label={`${title} reserve deposit`}
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            <button
              className="secondary-button"
              disabled={disabled}
              onClick={() =>
                void act("Reserve deposit", (fresh) => {
                  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value))
                    throw new Error(
                      "Enter a positive native amount with up to 18 decimals.",
                    );
                  const deposit = parseUnits(value, 18);
                  if (deposit === 0n)
                    throw new Error("Reserve deposit must be positive.");
                  return writeContractAsync({
                    address: fresh.provider,
                    abi: IProviderAccountingAbi,
                    functionName: "depositTo",
                    args: [fresh.recipient],
                    value: deposit,
                    chainId: expectedChain,
                    account: address,
                  });
                })
              }
            >
              Deposit provider reserve
            </button>
            {data.debt > data.nativeBalance && (
              <button
                className="secondary-button"
                disabled={disabled}
                onClick={() =>
                  void act("Contract debt funding", (fresh) => {
                    if (fresh.debt <= fresh.nativeBalance)
                      throw new Error(
                        "Contract balance already covers its debt. Refresh to cover debt instead.",
                      );
                    return sendTransactionAsync({
                      to: fresh.recipient,
                      value: fresh.debt - fresh.nativeBalance,
                      chainId: expectedChain,
                      account: address,
                    });
                  })
                }
              >
                Fund contract debt shortfall ·{" "}
                {formatEther(data.debt - data.nativeBalance)} {symbol}
              </button>
            )}
            <button
              className="secondary-button"
              disabled={
                disabled || data.debt === 0n || data.nativeBalance < data.debt
              }
              onClick={() =>
                void act("Debt cover", (fresh) => {
                  if (fresh.debt === 0n || fresh.nativeBalance < fresh.debt)
                    throw new Error(
                      "Contract native balance must cover current provider debt.",
                    );
                  return writeContractAsync({
                    ...contract,
                    functionName: "coverDebt",
                  });
                })
              }
            >
              Cover debt from contract balance
            </button>
            {network === "base" && (
              <button
                className="secondary-button"
                disabled={disabled}
                onClick={() =>
                  void act("Queue snapshot", () =>
                    writeContractAsync({
                      address: m.base.target as Address,
                      abi: ExitPulseQueue4626Abi,
                      functionName: "publishQueueSnapshot",
                      chainId: expectedChain,
                      account: address,
                    }),
                  )
                }
              >
                Publish queue snapshot
              </button>
            )}
            {network === "base" && (
              <button
                className="secondary-button"
                disabled={disabled}
                onClick={() =>
                  void act("Liquidity snapshot", () =>
                    writeContractAsync({
                      address: m.base.signalAdapter as Address,
                      abi: LiquiditySignalAdapterAbi,
                      functionName: "publishSnapshot",
                      chainId: expectedChain,
                      account: address,
                    }),
                  )
                }
              >
                Publish liquidity snapshot
              </button>
            )}
            {state && (
              <button
                className="secondary-button"
                disabled={
                  disabled ||
                  !state.activated ||
                  state.debt > 0n ||
                  !!executorDebt ||
                  executorUnavailable ||
                  cooldown
                }
                onClick={() =>
                  void act("Automation resume", async (fresh) => {
                    const executor = await readFunding(baseClient, m, "base");
                    const e = fresh as EngineFunding;
                    if (
                      !e.activated ||
                      e.debt > 0n ||
                      executor.debt > 0n ||
                      e.timestamp < e.lastResume + 60n
                    )
                      throw new Error(
                        "Clear both provider debts and wait for the 60-second resume cooldown.",
                      );
                    return writeContractAsync({
                      ...contract,
                      abi: ExitPulseReactiveAbi,
                      functionName: "resume",
                    });
                  })
                }
              >
                Resume automation{cooldown ? " · cooldown" : ""}
              </button>
            )}
          </div>
          {busy && (
            <p role="status" className="telemetry-note">
              {busy}…
            </p>
          )}
          {message && (
            <p role="status" className="positive-text">
              {message}
            </p>
          )}
          {error && (
            <p role="alert" className="telemetry-error">
              {error}
            </p>
          )}
        </>
      )}
    </article>
  );
}
