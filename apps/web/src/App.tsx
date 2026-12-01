import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  Activity as Pulse,
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  ExternalLink,
  FlaskConical,
  Globe2,
  History,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  Monitor,
  Moon,
  Network,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sun,
  Wallet,
  X,
  Zap,
  BarChart3,
  Code2,
} from "lucide-react";
import {
  useAccount,
  useConnect,
  useDisconnect,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import type { Address } from "viem";
import {
  amount,
  parseRequest,
  ratio,
  ExitPulseQueue4626Abi as queueAbi,
  LegacyVault4626FixtureAbi as vaultAbi,
} from "@exitpulse/shared";
import { useTheme } from "./theme";
import type { Theme } from "./theme";
import { initialDemo, demoRequest, demoRepay, demoClaim, unit } from "./demo";
import type { Position, Activity } from "./demo";
import { useDeployment, useChainState } from "./useDeployment";
import { baseClient } from "./clients";
import { TracePanel } from "./TracePanel";
import { FundingPanel } from "./FundingPanel";
import { SdkPage } from "./SdkPage";
const navigation = [
  { path: "/", label: "Overview", icon: LayoutDashboard },
  { path: "/exits", label: "My exits", icon: ArrowDownToLine },
  { path: "/trace", label: "Activity & trace", icon: History },
  { path: "/benchmarks", label: "Benchmarks", icon: BarChart3 },
  { path: "/operator", label: "Operator", icon: Settings2 },
  { path: "/sdk", label: "SDK", icon: Code2 },
];
const titles: Record<string, string> = {
  "/": "Overview",
  "/exits": "My exits",
  "/trace": "Activity & trace",
  "/benchmarks": "Benchmarks",
  "/operator": "Operator",
  "/sdk": "SDK",
};
function Badge({
  children,
  tone = "info",
}: {
  children: ReactNode;
  tone?: "success" | "pending" | "info" | "neutral";
}) {
  return (
    <span className={`badge ${tone}`}>
      <i />
      {children}
    </span>
  );
}
function Logo() {
  return (
    <a href="/" className="brand">
      <span className="brand-mark">
        <Pulse size={25} strokeWidth={2.5} />
      </span>
      <span>
        Exit<span className="brand-light">Pulse</span>
        <sup>β</sup>
      </span>
    </a>
  );
}
export function App() {
  const [path, setPath] = useState(location.pathname);
  const [mobile, setMobile] = useState(false);
  const [demo, setDemo] = useState(initialDemo);
  const [input, setInput] = useState("60");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState("All activity");
  const { theme, setTheme } = useTheme();
  const { address, chainId, isConnected } = useAccount();
  const { connect, connectors, error: connectError } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const queryClient = useQueryClient();
  const manifest = useDeployment();
  const chain = useChainState(manifest.data, address);
  const isDemo = !manifest.data;
  const positions = isDemo ? demo.positions : (chain.data?.positions ?? []);
  const balance = isDemo ? demo.balance : (chain.data?.balance ?? 0n);
  const activities = isDemo ? demo.activities : (chain.data?.activities ?? []);
  const sharesDecimals = manifest.data?.parameters.shareDecimals ?? 6;
  const assetDecimals = manifest.data?.parameters.assetDecimals ?? 6;
  const pending = positions.reduce((a, p) => a + p.pending, 0n);
  const claimable = positions.reduce((a, p) => a + p.claimable, 0n);
  const requested = positions.reduce((a, p) => a + p.requested, 0n);
  const fulfilled = requested - pending;
  const percent = ratio(fulfilled, requested);
  const route =
    path === "/app" || path === "/app/"
      ? "/"
      : path.startsWith("/trace")
        ? "/trace"
        : path;
  const title = titles[route] ?? "Page not found";
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const pop = () => setPath(location.pathname);
    addEventListener("popstate", pop);
    return () => removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    if (!mobile) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobile(false);
      if (e.key === "Tab") {
        const controls = document.querySelectorAll<HTMLElement>(
          ".mobile-sidebar a[href], .mobile-sidebar button:not([disabled])",
        );
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    addEventListener("keydown", key);
    const desktop = matchMedia("(min-width: 761px)");
    const resize = () => {
      if (desktop.matches) setMobile(false);
    };
    desktop.addEventListener("change", resize);
    return () => {
      removeEventListener("keydown", key);
      desktop.removeEventListener("change", resize);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [mobile]);
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(""), 7000);
      return () => clearTimeout(t);
    }
  }, [notice]);
  function navigate(value: string) {
    if (value === "/") value = "/app";
    history.pushState({}, "", value);
    setPath(value);
    setMobile(false);
    setError("");
    window.scrollTo(0, 0);
  }
  async function transaction(
    label: string,
    action: () => Promise<`0x${string}`>,
  ) {
    setError("");
    setBusy(label);
    try {
      if (
        !manifest.data ||
        !address ||
        chainId !== 84532 ||
        chain.isError ||
        manifest.isError ||
        !chain.data
      )
        throw new Error(
          "Connect to the configured Base Sepolia deployment before transacting.",
        );
      const hash = await action();
      setBusy("Waiting for confirmation");
      const receipt = await baseClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success")
        throw new Error("Transaction reverted.");
      await queryClient.invalidateQueries({ queryKey: ["chain-state"] });
      setNotice(`Confirmed · ${hash.slice(0, 10)}…`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transaction failed.");
    } finally {
      setBusy("");
    }
  }
  function request(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const shares = parseRequest(input, sharesDecimals, balance);
      if (isDemo) {
        setDemo((s) => demoRequest(s, shares));
        setNotice("Demo request queued. No wallet transaction was sent.");
        return;
      }
      const b = manifest.data!.base;
      if ((chain.data?.allowance ?? 0n) < shares) {
        void transaction("Approve exact shares", () =>
          writeContractAsync({
            address: b.sourceVault as Address,
            abi: vaultAbi,
            functionName: "approve",
            args: [b.target as Address, shares],
          }),
        );
      } else {
        void transaction("Request exit", () =>
          writeContractAsync({
            address: b.target as Address,
            abi: queueAbi,
            functionName: "requestExit",
            args: [shares, address!, 0],
          }),
        );
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function claim(p: Position) {
    if (isDemo) {
      setDemo((s) => demoClaim(s, p.epoch));
      setNotice("Demo assets claimed. No wallet transaction was sent.");
    } else
      void transaction("Claim assets", () =>
        writeContractAsync({
          address: manifest.data!.base.target as Address,
          abi: queueAbi,
          functionName: "claimAssets",
          args: [p.epoch, p.claimable, address!],
        }),
      );
  }
  function repay(value: bigint) {
    try {
      setDemo((s) => demoRepay(s, value));
      setNotice(
        "Demo liquidity received and proportionally reserved. No network transaction was sent.",
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const wrongChain = !isDemo && isConnected && chainId !== 84532;
  const writesUnavailable =
    !!busy ||
    (!isDemo &&
      (!isConnected ||
        wrongChain ||
        chain.isError ||
        manifest.isError ||
        !chain.data));
  const totalPending = isDemo
    ? positions.reduce(
        (a, p) =>
          a +
          (p.pending * (p.epoch === 1n ? 5n : 1n)) / (p.epoch === 1n ? 3n : 1n),
        0n,
      )
    : (chain.data?.escrow ?? 0n);
  const navContent = (
    <>
      <Logo />
      <div className="nav-caption">WORKSPACE</div>
      <nav aria-label="Main navigation">
        {navigation.map(({ path: p, label, icon: Icon }) => (
          <a
            key={p}
            href={p === "/" ? "/app" : p}
            onClick={(e) => {
              e.preventDefault();
              navigate(p);
            }}
            className={route === p ? "nav-link active" : "nav-link"}
            aria-current={route === p ? "page" : undefined}
          >
            <Icon size={19} />
            <span>{label}</span>
            {p === "/exits" && positions.length > 0 && (
              <span className="nav-count">{positions.length}</span>
            )}
          </a>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <div className="network-card">
          <span className="network-mark">B</span>
          <div>
            <strong>{isDemo ? "Demo environment" : "Base Sepolia"}</strong>
            <small>
              {isDemo
                ? "Explore the exit flow"
                : "Testnet · No real-value assets"}
            </small>
            <span className="connected-dot">
              {isDemo ? "Interactive preview" : "Contract state"}
            </span>
          </div>
        </div>
        <div className="theme-control" role="group" aria-label="Appearance">
          {(
            [
              { value: "light", icon: Sun },
              { value: "dark", icon: Moon },
              { value: "system", icon: Monitor },
            ] as const
          ).map(({ value, icon: Icon }) => (
            <button
              type="button"
              key={value}
              aria-label={`${value[0].toUpperCase() + value.slice(1)} theme`}
              aria-pressed={theme === value}
              onClick={() => setTheme(value as Theme)}
              className={theme === value ? "selected" : ""}
            >
              <Icon size={16} />
              <span>{value}</span>
            </button>
          ))}
        </div>
        <div className="sidebar-footer">
          <ShieldCheck size={15} />
          <span>Vault withdrawal queue</span>
          <span className="version">v0.1</span>
        </div>
      </div>
    </>
  );
  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">{navContent}</aside>
      {mobile && (
        <div className="mobile-overlay" onClick={() => setMobile(false)}>
          <aside
            className="mobile-sidebar"
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="icon-button close-menu"
              ref={closeRef}
              aria-label="Close menu"
              onClick={() => setMobile(false)}
            >
              <X />
            </button>
            {navContent}
          </aside>
        </div>
      )}
      <div className="workspace" inert={mobile ? true : undefined}>
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              className="icon-button menu-button"
              aria-label="Open menu"
              onClick={() => setMobile(true)}
            >
              <Menu size={22} />
            </button>
            <span className="breadcrumb-root">Workspace</span>
            <ChevronRight size={14} />
            <strong>{title}</strong>
          </div>
          <div className="topbar-actions">
            <span className="network-pill">
              <span className="base-symbol" />
              {isDemo ? "Demo" : "Base Sepolia"}
              <ChevronDown size={12} />
            </span>
            <button
              className="wallet-button"
              onClick={() =>
                isConnected
                  ? disconnect()
                  : connect({ connector: connectors[0] })
              }
              disabled={!connectors.length}
            >
              <Wallet size={16} />
              <span>
                {address
                  ? `${address.slice(0, 6)}…${address.slice(-4)}`
                  : "Connect wallet"}
              </span>
            </button>
          </div>
        </header>
        <main id="main">
          <div className="environment-bar">
            <span>
              <FlaskConical size={15} />
              {isDemo ? "Interactive demo" : "Connected deployment"}
              <span className="environment-detail">
                {isDemo
                  ? "Local simulation. No blockchain transactions or measured latency."
                  : manifest.data?.deploymentId}
              </span>
            </span>
            {isDemo ? (
              <button
                onClick={() => {
                  setDemo(initialDemo());
                  setNotice("Demo reset.");
                }}
              >
                <RotateCcw size={13} /> Reset demo
              </button>
            ) : (
              <span className="connected-dot">
                {chain.isError
                  ? "RPC unavailable"
                  : chain.isPending
                    ? "Loading state"
                    : "Reading on-chain state"}
              </span>
            )}
          </div>
          {!isDemo && chain.isPending && (
            <div className="alert" role="status">
              <LoaderCircle className="spin" size={16} />
              Loading contract state…
            </div>
          )}
          {(manifest.isError || chain.isError) && (
            <div className="alert error" role="alert">
              {manifest.error?.message || chain.error?.message}{" "}
              <button
                onClick={() => {
                  void manifest.refetch();
                  void chain.refetch();
                }}
              >
                Retry
              </button>
            </div>
          )}
          {wrongChain && (
            <div className="alert" role="alert">
              Exit requests and claims require Base Sepolia.{" "}
              <button onClick={() => switchChain({ chainId: 84532 })}>
                Switch network
              </button>
            </div>
          )}
          {connectError && (
            <div className="alert error" role="alert">
              {connectError.message}
            </div>
          )}
          {error && (
            <div className="alert error" role="alert">
              {error}
            </div>
          )}
          {busy && (
            <div className="alert">
              <LoaderCircle className="spin" size={16} />
              {busy}…
            </div>
          )}
          {route === "/" && (
            <>
              <section className="page-heading">
                <div className="eyebrow">VAULT WITHDRAWALS</div>
                <div className="heading-row">
                  <div>
                    <h1>Your vault withdrawals</h1>
                    <p>
                      Queue your vault shares. Claim when liquidity is ready.
                    </p>
                  </div>
                  <div className="powered">
                    <Zap size={15} />
                    <span>
                      Powered by <strong>Reactive</strong>
                    </span>
                  </div>
                </div>
              </section>
              <div className="dashboard-grid">
                <div className="dashboard-main">
                  <section className="summary-card">
                    <div className="summary-main">
                      <div className="summary-label">
                        <span className="summary-icon">
                          <ArrowDownLeft size={20} />
                        </span>
                        Your exit overview
                        <Badge tone={claimable > 0n ? "success" : "pending"}>
                          {!isDemo && !isConnected
                            ? "Connect wallet"
                            : claimable > 0n
                              ? "Assets ready"
                              : pending > 0n
                                ? "In the queue"
                                : "No pending exits"}
                        </Badge>
                      </div>
                      <div className="summary-number">
                        {amount(pending, sharesDecimals)}
                        <span>shares pending</span>
                      </div>
                      <p>
                        {!isDemo && !isConnected
                          ? "Connect your wallet to view your exit positions."
                          : pending > 0n
                            ? "Your shares are queued for a proportional fill."
                            : "Request a withdrawal or check your available claims."}
                      </p>
                      <div className="summary-footer">
                        <span>
                          <ShieldCheck size={14} /> Reserved before you claim
                        </span>
                        <button onClick={() => navigate("/exits")}>
                          View my exits <ArrowRight size={15} />
                        </button>
                      </div>
                    </div>
                    <div
                      className="progress-donut"
                      style={
                        { "--progress": `${percent}%` } as React.CSSProperties
                      }
                    >
                      <div>
                        <strong>
                          {percent.toFixed(0)}
                          <span>%</span>
                        </strong>
                        <small>Fulfilled</small>
                      </div>
                    </div>
                  </section>
                  <div className="metrics-grid">
                    <Metric
                      icon={<Wallet size={18} />}
                      label="Available shares"
                      value={amount(balance, sharesDecimals)}
                      suffix="dcUSD"
                      hint={
                        !isDemo && !isConnected
                          ? "Wallet not connected"
                          : "In your wallet"
                      }
                    />
                    <Metric
                      icon={<CheckCircle2 size={18} />}
                      label="Ready to claim"
                      value={amount(claimable, assetDecimals)}
                      suffix="dUSD"
                      hint={
                        claimable > 0n
                          ? "Funded and reserved"
                          : "Waiting for liquidity"
                      }
                      positive={claimable > 0n}
                    />
                    <Metric
                      icon={<Network size={18} />}
                      label="Queue demand"
                      value={amount(totalPending, sharesDecimals)}
                      suffix="shares"
                      hint="Across active cohorts"
                    />
                  </div>
                  <section className="panel activity-panel">
                    <div className="panel-heading">
                      <div>
                        <h2>Recent activity</h2>
                        <p>Recent requests, fills and claims.</p>
                      </div>
                      <button
                        className="text-button"
                        onClick={() => navigate("/trace")}
                      >
                        View all <ArrowUpRight size={15} />
                      </button>
                    </div>
                    <div className="activity-tabs">
                      {["All activity", "Requests", "Claims"].map((t) => (
                        <button
                          key={t}
                          className={tab === t ? "selected" : ""}
                          onClick={() => setTab(t)}
                        >
                          {t}
                        </button>
                      ))}
                      <span className="data-label">
                        {isDemo ? "Demo activity" : "Recent on-chain events"}
                      </span>
                    </div>
                    <ActivityList
                      activities={activities
                        .filter((a) =>
                          tab === "Requests"
                            ? a.title.includes("request")
                            : tab === "Claims"
                              ? a.title.includes("claimed")
                              : true,
                        )
                        .slice(0, 5)}
                      decimals={assetDecimals}
                      navigate={navigate}
                      demo={isDemo || manifest.data?.environment === "local"}
                    />
                  </section>
                  <div className="explainer">
                    <span className="explainer-icon">
                      <ShieldCheck size={23} />
                    </span>
                    <div>
                      <strong>How the cohort shares liquidity</strong>
                      <p>
                        Each member receives the same fill percentage. The queue
                        reserves the assets before they can be claimed.
                      </p>
                    </div>
                    <button
                      className="icon-button"
                      aria-label="Read queue rules"
                      onClick={() => navigate("/exits")}
                    >
                      <ArrowRight size={19} />
                    </button>
                  </div>
                </div>
                <aside className="dashboard-aside">
                  <section className="panel request-panel">
                    <div className="request-heading">
                      <span className="request-icon">
                        <ArrowDownToLine size={20} />
                      </span>
                      <h2>Request an exit</h2>
                    </div>
                    <p>Put your vault shares in the queue.</p>
                    <div className="source-selector">
                      <span className="source-logo">
                        <span />
                      </span>
                      <div>
                        <strong>Demo Credit Vault</strong>
                        <small>
                          dcUSD <span>·</span>{" "}
                          {isDemo ? "Fixture source" : "ERC-4626 source"}
                        </small>
                      </div>
                      <Badge tone="neutral">4626</Badge>
                    </div>
                    <form onSubmit={request}>
                      <div className="field-label">
                        <label htmlFor="shares">Shares to redeem</label>
                        <span>
                          Available: {amount(balance, sharesDecimals, 0)}
                        </span>
                      </div>
                      <div className="amount-input">
                        <input
                          id="shares"
                          inputMode="decimal"
                          value={input}
                          onChange={(e) => setInput(e.target.value)}
                          placeholder="0"
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setInput(
                              (
                                balance /
                                10n ** BigInt(sharesDecimals)
                              ).toString(),
                            )
                          }
                        >
                          MAX
                        </button>
                        <span>dcUSD</span>
                      </div>
                      <div className="estimate">
                        <span>Minimum price</span>
                        <strong>
                          {isDemo
                            ? "1.00"
                            : amount(
                                (BigInt(
                                  manifest.data!.parameters.minAssetPerShareRay,
                                ) *
                                  10n ** BigInt(sharesDecimals)) /
                                  10n ** 27n,
                                assetDecimals,
                                4,
                              )}{" "}
                          dUSD / share
                        </strong>
                      </div>
                      <div className="request-details">
                        <div>
                          <span>Request size</span>
                          <strong>Whole shares only</strong>
                        </div>
                        <div>
                          <span>Queue policy</span>
                          <strong>FIFO · Proportional</strong>
                        </div>
                        <div>
                          <span>Cohort seals after</span>
                          <strong>5 seconds</strong>
                        </div>
                      </div>
                      <button
                        className="primary-button request-submit"
                        disabled={
                          writesUnavailable || (!isDemo && chain.data?.paused)
                        }
                      >
                        {busy ? (
                          <LoaderCircle className="spin" size={17} />
                        ) : (
                          <ArrowDownToLine size={17} />
                        )}{" "}
                        {isDemo
                          ? "Try a demo request"
                          : !isConnected
                            ? "Connect wallet to request"
                            : (chain.data?.allowance ?? 0n) === 0n
                              ? "Approve shares"
                              : "Request exit"}
                        <ArrowRight size={16} />
                      </button>
                    </form>
                    <p className="form-note">
                      <ShieldCheck size={13} />
                      {isDemo
                        ? "Simulated actions. No funds move."
                        : "Exact approval. Assets stay on Base."}
                    </p>
                    <div className="fine-print">
                      Requests cannot be canceled. A price floor may delay the
                      queue. Fairness applies to ExitPulse participants.
                    </div>
                  </section>
                  <Automation
                    isDemo={isDemo}
                    repaid={demo.repaid}
                    claimable={claimable}
                    onRepay={() =>
                      repay(demo.repaid === 0n ? 25n * unit : 75n * unit)
                    }
                    settled={demo.repaid === 100n * unit}
                    paused={chain.data?.settlementPaused ?? false}
                  />
                  <a
                    className="learn-card"
                    href="/trace"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate("/trace");
                    }}
                  >
                    <span>
                      <Zap size={18} />
                    </span>
                    <div>
                      <strong>Follow the pulse</strong>
                      <p>See how your exit moves across networks.</p>
                    </div>
                    <ArrowUpRight size={16} />
                  </a>
                </aside>
              </div>
            </>
          )}
          {route === "/exits" && (
            <>
              <PageHeading
                title="Your withdrawal requests"
                text="Track pending shares and claim the assets already reserved for you."
              />
              <div className="metrics-grid">
                <Metric
                  icon={<Clock3 size={18} />}
                  label="Pending"
                  value={amount(pending, sharesDecimals)}
                  suffix="shares"
                  hint="Awaiting settlement"
                />
                <Metric
                  icon={<CheckCircle2 size={18} />}
                  label="Claimable"
                  value={amount(claimable, assetDecimals)}
                  suffix="dUSD"
                  hint="Reserved in the queue"
                  positive
                />
                <Metric
                  icon={<ArrowDownLeft size={18} />}
                  label="Claimed"
                  value={amount(
                    positions.reduce((s, p) => s + p.claimed, 0n),
                    assetDecimals,
                  )}
                  suffix="dUSD"
                  hint="Collected by your controller"
                />
              </div>
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h2>Exit positions</h2>
                    <p>
                      {isDemo
                        ? "Demo controller · cohort #1 holds 60 of 100 requested shares."
                        : address ||
                          "Connect your wallet to see your positions."}
                    </p>
                  </div>
                  <Badge tone="neutral">Legacy ERC-4626</Badge>
                </div>
                <div className="position-list">
                  {positions
                    .filter((p) => p.requested > 0n)
                    .map((p) => (
                      <div className="position" key={p.epoch.toString()}>
                        <span className="position-icon">
                          <ArrowDownToLine size={21} />
                        </span>
                        <div>
                          <strong>Cohort #{p.epoch.toString()}</strong>
                          <small>
                            {amount(p.requested, sharesDecimals)} shares
                            requested
                          </small>
                        </div>
                        <div>
                          <small>Pending</small>
                          <strong>
                            {amount(p.pending, sharesDecimals)}{" "}
                            <span>shares</span>
                          </strong>
                        </div>
                        <div>
                          <small>Ready to claim</small>
                          <strong
                            className={p.claimable > 0n ? "positive-text" : ""}
                          >
                            {amount(p.claimable, assetDecimals)}{" "}
                            <span>dUSD</span>
                          </strong>
                        </div>
                        <Badge tone={p.claimable > 0n ? "success" : "pending"}>
                          {p.claimable > 0n
                            ? p.pending > 0n
                              ? "Partially ready"
                              : "Ready"
                            : p.pending === 0n
                              ? "Claimed"
                              : p.isSealed
                                ? "Awaiting liquidity"
                                : "Awaiting seal"}
                        </Badge>
                        <button
                          className="secondary-button"
                          disabled={p.claimable === 0n || writesUnavailable}
                          onClick={() => claim(p)}
                        >
                          Claim assets <ArrowUpRight size={14} />
                        </button>
                      </div>
                    ))}
                  {positions.filter((p) => p.requested > 0n).length === 0 && (
                    <Empty
                      title="No exit positions yet"
                      text="Your controller's queued shares will appear here."
                    />
                  )}
                </div>
              </section>
              <section className="panel rules">
                <h2>Before you request</h2>
                <p>
                  Whole-share requests join a bounded cohort. Sealing fixes
                  membership and price policy. Cohorts settle in order; every
                  member is filled proportionally. A cohort can have pending
                  shares and claimable assets at the same time.
                </p>
                <p>
                  Original-vault shareholders can withdraw outside this queue
                  and compete for liquidity. ExitPulse supplies no insurance or
                  guaranteed completion time. Assets already reserved remain
                  separate from source liquidity.
                </p>
              </section>
            </>
          )}
          {route === "/trace" && (
            <>
              <PageHeading
                title="Transaction history"
                text="Check the demand signals, settlement results and claims."
              />
              <div className="trace-flow">
                {[
                  {
                    icon: ArrowDownToLine,
                    title: "Queue on Base",
                    text: "A sealed cohort is ready",
                  },
                  {
                    icon: Network,
                    title: "Join on Lasna",
                    text: "Demand meets capacity",
                  },
                  {
                    icon: Zap,
                    title: "Callback on Base",
                    text: "Actual assets are reserved",
                  },
                  {
                    icon: Wallet,
                    title: "Your claim",
                    text: "You collect your assets",
                  },
                ].map(({ icon: Icon, title, text }, i) => (
                  <div className="trace-node" key={title}>
                    <span>
                      <Icon size={22} />
                    </span>
                    <small>0{i + 1}</small>
                    <h3>{title}</h3>
                    <p>{text}</p>
                    {i < 3 && <ArrowRight className="flow-arrow" size={20} />}
                  </div>
                ))}
              </div>
              {manifest.data && (
                <TracePanel
                  m={manifest.data}
                  selected={path.split("/")[2]}
                  navigate={navigate}
                />
              )}
              {isDemo && (
                <section className="panel">
                  <div className="panel-heading">
                    <div>
                      <h2>
                        {path.split("/")[2]
                          ? "Command detail"
                          : "Transaction activity"}
                      </h2>
                      <p>
                        {isDemo
                          ? "Demo steps illustrate the flow. There are no network receipts."
                          : "Recent Base receipts. Inclusion is separate from safe/finalized status."}
                      </p>
                    </div>
                    <Badge tone={isDemo ? "neutral" : "info"}>
                      {isDemo ? "Simulation" : "On-chain"}
                    </Badge>
                  </div>
                  {path.split("/")[2] && (
                    <div className="command-id">{path.split("/")[2]}</div>
                  )}
                  <ActivityList
                    activities={activities}
                    navigate={navigate}
                    decimals={assetDecimals}
                    demo={isDemo || manifest.data?.environment === "local"}
                  />
                </section>
              )}
              {isDemo && (
                <div className="info-note">
                  <CircleHelp size={17} />
                  Real command hashes and cross-network receipt links appear
                  after a verified deployment is connected.
                </div>
              )}
            </>
          )}
          {route === "/operator" && (
            <>
              <PageHeading
                title="Automation and funding"
                text="Check provider balances, recovery status and testnet controls."
              />
              <div className="metrics-grid">
                <Metric
                  icon={<Network size={18} />}
                  label="Engine network"
                  value={
                    isDemo
                      ? "Simulated"
                      : manifest.data?.environment === "local"
                        ? "Local EVM"
                        : "Lasna"
                  }
                  hint="Processes demand and liquidity events"
                />
                <Metric
                  icon={<ShieldCheck size={18} />}
                  label="Claim reserves"
                  value={amount(
                    isDemo
                      ? (claimable * 5n) / 3n
                      : (chain.data?.reserved ?? 0n),
                    assetDecimals,
                  )}
                  suffix="dUSD"
                  hint="Isolated from gas budgets"
                />
                <Metric
                  icon={<Pulse size={18} />}
                  label="Settlement"
                  value={chain.data?.settlementPaused ? "Paused" : "Active"}
                  hint={isDemo ? "Demo environment" : "Current Base state"}
                />
              </div>
              <section className="panel operator-panel">
                <div>
                  <Badge tone="info">
                    {isDemo ? "Interactive fixture" : "Deployment controls"}
                  </Badge>
                  <h2>
                    {isDemo ? "Try a partial withdrawal" : "Queue operations"}
                  </h2>
                  <p>
                    {isDemo
                      ? "The demo starts with a 60 / 40 cohort and zero source liquidity. Repay 25 dUSD to reserve 15 / 10, then repay the remaining 75."
                      : "Permissionless sealing is available after five seconds. Guardian pauses do not change funded entitlements."}
                  </p>
                </div>
                <div className="operator-actions">
                  {isDemo ? (
                    <>
                      <button
                        className="primary-button"
                        disabled={demo.repaid !== 0n}
                        onClick={() => repay(25n * unit)}
                      >
                        Simulate 25 dUSD repayment <ArrowRight size={16} />
                      </button>
                      <button
                        className="secondary-button"
                        disabled={demo.repaid !== 25n * unit}
                        onClick={() => repay(75n * unit)}
                      >
                        Simulate remaining 75 dUSD
                      </button>
                      <button
                        className="text-button"
                        onClick={() => setDemo(initialDemo())}
                      >
                        <RotateCcw size={14} />
                        Reset demonstration
                      </button>
                    </>
                  ) : (
                    <>
                      {positions
                        .filter((p) => !p.isSealed)
                        .map((p) => (
                          <button
                            key={p.epoch.toString()}
                            className="secondary-button"
                            disabled={writesUnavailable}
                            onClick={() =>
                              void transaction("Seal cohort", () =>
                                writeContractAsync({
                                  address: manifest.data!.base
                                    .target as Address,
                                  abi: queueAbi,
                                  functionName: "sealIfMature",
                                  args: [p.epoch],
                                }),
                              )
                            }
                          >
                            Seal cohort #{p.epoch.toString()}
                          </button>
                        ))}
                      {address?.toLowerCase() ===
                        chain.data?.guardian.toLowerCase() && (
                        <button
                          className="secondary-button"
                          disabled={writesUnavailable}
                          onClick={() =>
                            void transaction("Update pause", () =>
                              writeContractAsync({
                                address: manifest.data!.base.target as Address,
                                abi: queueAbi,
                                functionName: "setPause",
                                args: [1, !chain.data?.settlementPaused],
                              }),
                            )
                          }
                        >
                          {chain.data?.settlementPaused ? "Resume" : "Pause"}{" "}
                          settlement
                        </button>
                      )}
                    </>
                  )}
                </div>
              </section>
              {manifest.data && <FundingPanel m={manifest.data} />}
              <div className="info-note">
                <CircleHelp size={17} />
                {isDemo
                  ? "This is a browser simulation. It does not measure network speed or fees."
                  : "Funding and recovery actions use native wallet funds on the selected network. Funded Base claims remain available independently of Lasna automation."}
              </div>
            </>
          )}
          {route === "/benchmarks" && (
            <>
              <PageHeading
                title="Latency benchmarks"
                text="Timing starts when both demand and available liquidity meet the settlement conditions."
              />
              <section className="panel benchmark-empty">
                <div className="benchmark-illustration">
                  <BarChart3 size={50} strokeWidth={1.3} />
                </div>
                <Badge tone="neutral">Not measured</Badge>
                <h2>No benchmark results yet</h2>
                <p>
                  No live benchmark campaign has been run. This dashboard will
                  show measured latency, timeouts, gas, and fees from the
                  reproducible observer records.
                </p>
                <div className="benchmark-target">
                  <span>Engineering target</span>
                  <strong>p95 &lt; 5 seconds</strong>
                  <small>
                    Eligibility → funded claimability. A target, not a result.
                  </small>
                </div>
                <div className="benchmark-method">
                  <span>100+ normal trials</span>
                  <span>1 / 5 / 15s polling baselines</span>
                  <span>Failures retained</span>
                </div>
              </section>
            </>
          )}
          {route === "/sdk" && <SdkPage />}
          {!titles[route] && (
            <Empty
              title="This page could not be found"
              text="Use the navigation to return to your exit dashboard."
            />
          )}
          <footer className="page-footer">
            <span>
              ExitPulse <span>·</span> Vault withdrawal queue
            </span>
            <span>
              <span className="footer-pulse" /> Assets on Base. Automation on
              Reactive.
            </span>
            <span>Testnet only</span>
          </footer>
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={19} />
          <span>{notice}</span>
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => setNotice("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
function Metric({
  icon,
  label,
  value,
  suffix,
  hint,
  positive = false,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  suffix?: string;
  hint: string;
  positive?: boolean;
}) {
  return (
    <section className={`metric ${positive ? "metric-positive" : ""}`}>
      <div className="metric-label">
        <span>{icon}</span>
        {label}
      </div>
      <div className="metric-value">
        {value}
        <span>{suffix}</span>
      </div>
      <small>
        {positive && <span className="tiny-dot" />}
        {hint}
      </small>
    </section>
  );
}
function PageHeading({ title, text }: { title: string; text: string }) {
  return (
    <section className="page-heading">
      <div className="eyebrow">YOUR EXITPULSE WORKSPACE</div>
      <h1>{title}</h1>
      <p>{text}</p>
    </section>
  );
}
function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="empty">
      <History size={28} />
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}
function ActivityList({
  activities,
  decimals,
  navigate,
  demo,
}: {
  activities: Activity[];
  decimals: number;
  navigate: (p: string) => void;
  demo: boolean;
}) {
  return (
    <div className="activity-list">
      {activities.length === 0 ? (
        <Empty
          title="Nothing here yet"
          text="Confirmed requests and claims will appear here."
        />
      ) : (
        activities.map((a, i) => (
          <div className="activity-row" key={`${a.id}-${i}`}>
            <span className={`activity-icon ${a.state}`}>
              {a.state === "success" ? (
                <Check size={18} />
              ) : (
                <ArrowDownToLine size={18} />
              )}
            </span>
            <div className="activity-copy">
              <strong>{a.title}</strong>
              <small>{a.detail}</small>
            </div>
            <div className="activity-amount">
              <strong>
                {a.amount !== undefined ? amount(a.amount, decimals) : "—"}{" "}
                <span>{a.unit}</span>
              </strong>
              <Badge tone={a.state === "success" ? "success" : "pending"}>
                {a.state === "success" ? "Completed" : "Pending"}
              </Badge>
            </div>
            <button
              className="icon-button"
              aria-label={`View ${a.title.toLowerCase()} details`}
              onClick={() => navigate(`/trace/${a.id}`)}
            >
              <ArrowUpRight size={17} />
            </button>
            {!demo && a.transactionHash && (
              <a
                className="receipt-link"
                href={`https://sepolia.basescan.org/tx/${a.transactionHash}`}
                target="_blank"
                rel="noreferrer"
                aria-label="Open transaction receipt"
              >
                <ExternalLink size={14} />
              </a>
            )}
          </div>
        ))
      )}
    </div>
  );
}
function Automation({
  isDemo,
  repaid,
  claimable,
  onRepay,
  settled,
  paused,
}: {
  isDemo: boolean;
  repaid: bigint;
  claimable: bigint;
  onRepay: () => void;
  settled: boolean;
  paused: boolean;
}) {
  return (
    <section className="panel automation-panel">
      <div className="automation-title">
        <span className="pulse-mark">
          <Pulse size={18} />
        </span>
        <h2>Withdrawal status</h2>
        <span className="live-indicator">
          {isDemo ? "DEMO" : paused ? "PAUSED" : "BASE"}
        </span>
      </div>
      <div className="automation-step complete">
        <span>
          <Check size={12} />
        </span>
        <div>
          <strong>Demand received</strong>
          <small>Sealed shares enter the queue</small>
        </div>
      </div>
      <div
        className={`automation-step ${claimable > 0n || settled ? "complete" : "current"}`}
      >
        <span>
          {claimable > 0n || settled ? (
            <Check size={12} />
          ) : (
            <span className="step-dot" />
          )}
        </span>
        <div>
          <strong>
            {paused
              ? "Settlement paused"
              : claimable > 0n || settled
                ? "Assets reserved"
                : "Waiting for liquidity"}
          </strong>
          <small>
            {isDemo
              ? `${amount(repaid)} of 100.00 dUSD repaid`
              : "Capacity is rechecked at settlement"}
          </small>
        </div>
      </div>
      <div
        className={`automation-step last ${claimable > 0n ? "current" : ""}`}
      >
        <span>
          <Wallet size={11} />
        </span>
        <div>
          <strong>Claim your reserved assets</strong>
          <small>You choose when to collect</small>
        </div>
      </div>
      {isDemo && !settled && (
        <button className="demo-repay" onClick={onRepay}>
          <FlaskConical size={14} /> Simulate {repaid === 0n ? "25" : "75"} dUSD
          repayment <ArrowRight size={14} />
        </button>
      )}
    </section>
  );
}
