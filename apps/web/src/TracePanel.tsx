import { useQuery } from "@tanstack/react-query";
import { correlateCommands, eventFinality, amount } from "@exitpulse/shared";
import type {
  Deployment,
  HistoryEvent,
  HistorySnapshot,
} from "@exitpulse/shared";
import { baseClient } from "./clients";
import { engineClient, telemetryKey, useHistory } from "./useTelemetry";

export function ReceiptLink({
  event,
  m,
}: {
  event: HistoryEvent;
  m: Deployment;
}) {
  const text = `${event.chain === "base" ? "Base" : "Lasna"} · block ${event.log.blockNumber} · ${event.log.transactionHash.slice(0, 12)}…`;
  return m.environment === "local" ? (
    <span>{text} · local receipt</span>
  ) : (
    <a
      href={`${event.chain === "base" ? "https://sepolia.basescan.org" : "https://lasna.reactscan.net"}/tx/${event.log.transactionHash}`}
      target="_blank"
      rel="noreferrer"
    >
      {text} ↗
    </a>
  );
}
export function TracePanel({
  m,
  selected,
  navigate,
}: {
  m: Deployment;
  selected?: string;
  navigate: (path: string) => void;
}) {
  const base = useHistory(m, "base");
  const lasna = useHistory(m, "lasna");
  const events = [...(base.data?.events ?? []), ...(lasna.data?.events ?? [])];
  const commands = correlateCommands(events).reverse();
  const transaction = events.find(
    (e) => e.log.transactionHash.toLowerCase() === selected?.toLowerCase(),
  );
  const traces = selected
    ? commands.filter(
        (c) =>
          c.id === selected.toLowerCase() ||
          (transaction && c.epoch === transaction.args.epoch),
      )
    : commands.slice(0, 20);
  const selectedTrace = traces.find((c) => c.id === selected?.toLowerCase());
  const receipts = useQuery({
    queryKey: [
      "trace-receipts",
      ...telemetryKey(m),
      selected,
      ...traces.flatMap((t) =>
        [t.queue, t.liquidity, ...t.dispatches, ...t.results, ...t.fills]
          .filter((e): e is HistoryEvent => !!e)
          .map((e) => e.identity),
      ),
    ],
    enabled: !!selectedTrace && !base.isError && !lasna.isError,
    refetchInterval: 10_000,
    retry: false,
    queryFn: async () => {
      const trace = selectedTrace!;
      const expected = [
        trace.queue,
        trace.liquidity,
        ...trace.dispatches,
        ...trace.results,
        ...trace.fills,
      ].filter((e): e is HistoryEvent => !!e);
      const checked = new Set<string>();
      for (const event of expected) {
        const key = `${event.chain}:${event.log.transactionHash}`;
        if (checked.has(key)) continue;
        const client = event.chain === "base" ? baseClient : engineClient(m);
        const receipt = await client.getTransactionReceipt({
          hash: event.log.transactionHash,
        });
        const block = await client.getBlock({
          blockNumber: receipt.blockNumber,
        });
        if (
          receipt.status !== "success" ||
          receipt.blockHash !== event.log.blockHash ||
          block.hash !== receipt.blockHash
        )
          throw new Error(
            "A trace receipt is missing, reverted, or no longer canonical.",
          );
        // Verify every expected log from this transaction, including fill + ACK.
        for (const e of expected.filter(
          (e) =>
            e.chain === event.chain &&
            e.log.transactionHash === event.log.transactionHash,
        )) {
          if (
            !receipt.logs.some(
              (l) =>
                l.logIndex === e.log.logIndex &&
                l.address.toLowerCase() === e.log.address.toLowerCase() &&
                l.data === e.log.data &&
                l.topics.join() === e.log.topics.join(),
            )
          )
            throw new Error("Trace event is absent from its receipt.");
        }
        checked.add(key);
      }
      return checked.size;
    },
  });
  const snapshots: Partial<Record<"base" | "lasna", HistorySnapshot>> = {
    base: base.data,
    lasna: lasna.data,
  };
  function eventRow(
    label: string,
    event: HistoryEvent | undefined,
    detail: string,
  ) {
    const snapshot = event && snapshots[event.chain];
    const freshness = event?.chain === "base" ? base.isError : lasna.isError;
    return (
      <li
        className="trace-evidence-row"
        key={`${label}-${event?.identity ?? "missing"}`}
      >
        <div>
          <strong>{label}</strong>
          <p>{detail}</p>
          {event && (
            <small>
              <ReceiptLink event={event} m={m} />
            </small>
          )}
        </div>
        <span className="evidence-status">
          {event && snapshot
            ? freshness
              ? "Cached · RPC unavailable"
              : eventFinality(event, snapshot, m.environment === "local")
            : "Not observed"}
        </span>
      </li>
    );
  }
  return (
    <section
      className="panel telemetry-panel"
      aria-label="Cross-network command trace"
    >
      <div className="panel-heading">
        <div>
          <h2>Command evidence</h2>
          <p>
            Exact origin facts, dispatch attempts, callback results, and actual
            asset reservations.
          </p>
        </div>
      </div>
      <div className="history-progress">
        {(
          [
            ["Base", base],
            [m.environment === "local" ? "Engine (local)" : "Lasna", lasna],
          ] as const
        ).map(([label, query]) => (
          <p key={label} role={query.isError ? "status" : undefined}>
            <strong>{label}:</strong>{" "}
            {query.isError
              ? "RPC unavailable. Cached evidence may be stale."
              : !query.data
                ? "Reading history…"
                : query.data.complete
                  ? `History checked through block ${query.data.head}`
                  : `Indexing from deployment · next block ${query.data.nextBlock} of ${query.data.head}`}
            {!!query.data?.resets &&
              ` · rebuilt after ${query.data.resets} chain reset(s)`}
          </p>
        ))}
      </div>
      {m.environment !== "local" && (
        <p className="telemetry-note">
          Included events are not necessarily final. Safe/finalized labels
          appear only when the RPC supports those block tags.
        </p>
      )}
      {selected && (
        <div className="trace-selection">
          <code>{selected}</code>
          <button className="text-button" onClick={() => navigate("/trace")}>
            All commands
          </button>
        </div>
      )}
      {receipts.isError && (
        <p className="telemetry-error" role="alert">
          Receipt verification failed. Refresh before relying on this trace.
        </p>
      )}
      {selectedTrace && !receipts.isError && (
        <p className="telemetry-note">
          {receipts.data !== undefined && !base.isError && !lasna.isError
            ? `${receipts.data} canonical transaction receipt(s) verified.`
            : "Verifying canonical transaction receipts…"}
        </p>
      )}
      {!traces.length && (
        <div className="empty">
          <h3>
            {selected
              ? "No matching command observed"
              : "No settlement commands observed"}
          </h3>
          <p>
            {base.data?.complete && lasna.data?.complete
              ? "A sealed cohort and executable liquidity must meet before dispatch."
              : "History is incomplete. Missing evidence may still be indexing."}
          </p>
        </div>
      )}
      {traces.map((t) => (
        <article className="command-trace" key={t.id}>
          <header>
            <div>
              <small>Cohort #{t.epoch.toString()}</small>
              <button
                className="text-button command-hash"
                onClick={() => navigate(`/trace/${t.id}`)}
              >
                {t.id}
              </button>
            </div>
            <strong
              className={
                t.issues.length
                  ? "telemetry-error"
                  : t.fills.length
                    ? "positive-text"
                    : ""
              }
            >
              {t.state}
            </strong>
          </header>
          <p className="telemetry-note">
            {t.exactFacts
              ? "Both exact origin log identities and sequence numbers match the dispatch."
              : "Exact origin correlation is incomplete. No substitute snapshots are used."}{" "}
            {t.dispatches.length} dispatch attempt(s);{" "}
            {t.results.filter((r) => r.args.duplicate).length} duplicate
            acknowledgment(s).
          </p>
          {t.issues.map((issue) => (
            <p role="alert" className="telemetry-error" key={issue}>
              {issue}
            </p>
          ))}
          <ol className="trace-evidence">
            {eventRow(
              "Queue fact",
              t.queue,
              t.queue
                ? `Sequence ${t.queue.args.seq} · ${amount(t.queue.args.pendingShares as bigint, m.parameters.shareDecimals)} shares pending`
                : "The dispatch's exact queue event has not been found.",
            )}
            {eventRow(
              "Liquidity fact",
              t.liquidity,
              t.liquidity
                ? `Sequence ${t.liquidity.args.seq} · ${amount(t.liquidity.args.maxExecutableShares as bigint, m.parameters.shareDecimals)} executable shares`
                : "The dispatch's exact capacity event has not been found.",
            )}
            {t.dispatches.map((d, i) =>
              eventRow(
                `Dispatch ${i + 1}`,
                d,
                `Source-share cap ${amount(d.args.maxShares as bigint, m.parameters.shareDecimals)}`,
              ),
            )}
            {eventRow(
              "Callback acknowledgment",
              t.results[0],
              t.results.length
                ? t.state
                : "Awaiting an authenticated Base result.",
            )}
            {eventRow(
              "Economic fill",
              t.fills[0],
              t.fills[0]
                ? `${amount(t.fills[0].args.filledShares as bigint, m.parameters.shareDecimals)} shares redeemed · ${amount(t.fills[0].args.receivedAssets as bigint, m.parameters.assetDecimals)} dUSD actually reserved`
                : "No funded asset reservation observed for this command.",
            )}
          </ol>
          {!!t.claims.length && (
            <details>
              <summary>Cohort claims ({t.claims.length})</summary>
              <p className="telemetry-note">
                Claims draw cumulative cohort entitlements and may span several
                fills. They are not assigned to one command.
              </p>
              {t.claims.map((c) => (
                <p className="cohort-claim" key={c.identity}>
                  {amount(c.args.assets as bigint, m.parameters.assetDecimals)}{" "}
                  dUSD · <ReceiptLink event={c} m={m} />
                </p>
              ))}
            </details>
          )}
        </article>
      ))}
      {!selected && commands.length > 20 && (
        <p className="telemetry-note">
          Showing the latest 20 commands. Open a command URL to inspect older
          indexed evidence.
        </p>
      )}
    </section>
  );
}
