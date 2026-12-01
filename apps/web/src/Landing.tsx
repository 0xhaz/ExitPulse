import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleCheck,
  Code2,
  ExternalLink,
  Layers3,
  LockKeyhole,
  Menu,
  Monitor,
  Moon,
  Network,
  RotateCcw,
  ShieldCheck,
  Sun,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import { useTheme } from "./theme";
import "./landing.css";

const features = [
  {
    icon: Layers3,
    label: "Fair allocation",
    title: "Partial fills keep your share proportional.",
    text: "If you hold 60 of a cohort's 100 requested shares, you receive 60% of each fill. That proportion stays the same after you claim a partial fill.",
  },
  {
    icon: LockKeyhole,
    label: "Assets stay on Base",
    title: "Your assets stay on Base.",
    text: "Reactive reads the demand and liquidity signals, then requests a callback on Base. Your vault shares and the assets reserved for claims stay on Base throughout the withdrawal.",
  },
  {
    icon: Code2,
    label: "Transaction history",
    title: "Check each step in the transaction trace.",
    text: "Match the queue and liquidity snapshots to the Reactive dispatch and Base receipt. The trace shows how much was filled and reserved for claims, so you can check the result before claiming.",
  },
];
const steps = [
  {
    title: "Queue your shares",
    text: "Approve the exact amount and request an exit. A short cohort window brings requests together; sealing fixes the membership and proportions.",
    icon: Layers3,
    detail: "Your request joins a FIFO queue.",
  },
  {
    title: "Wait for available liquidity",
    text: "Reactive joins sealed demand with available source capacity. When both are eligible, an authenticated callback requests settlement on Base.",
    icon: Zap,
    detail: "You do not need to send a settlement transaction.",
  },
  {
    title: "Claim your available assets",
    text: "Actual assets received are reserved for the cohort. Claim your funded portion whenever you choose, while unfilled shares keep their place.",
    icon: Wallet,
    detail: "Unfilled shares stay queued after you claim.",
  },
];
const questions = [
  [
    "What can I try today?",
    "The legacy ERC-4626 queue is live on Base Sepolia and Reactive Lasna with a test lending fixture. You can request an exit, inspect partial fills, claim reserved assets, and follow the cross-network trace. Use test assets only.",
  ],
  [
    "Does ExitPulse move my assets between chains?",
    "No. Your shares and claim assets stay on Base. Reactive observes demand and liquidity events, then requests an authenticated callback on Base.",
  ],
  [
    "What happens when only some liquidity is available?",
    "The cohort receives a proportional partial fill. In the 60/40 example, 25 dUSD of proceeds funds 15 for Alice and 10 for Bob. Their remaining shares stay pending.",
  ],
  [
    "Is an exit immediate or guaranteed?",
    "No. Settlement depends on available liquidity, the price floor, network delivery, funding, and unpaused execution. Requests cannot be canceled. Original-vault shareholders can also withdraw outside the queue and compete for liquidity.",
  ],
  [
    "Has network latency been measured?",
    "The live settlement and claims passed verification. We have not yet run a controlled latency campaign or deliberate live recovery tests, so there are no measured latency results to report.",
  ],
];

export function Landing() {
  const { theme, setTheme } = useTheme();
  const [repaid, setRepaid] = useState(0);
  const [feature, setFeature] = useState(0);
  const [step, setStep] = useState(0);
  const [menu, setMenu] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sectionTitle = features[feature];
  const StepIcon = steps[step].icon;
  useEffect(() => {
    const sections = root.current?.querySelectorAll<HTMLElement>(".lp-reveal");
    if (!sections || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
      },
      { threshold: 0.08 },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!menu) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
        menuButton.current?.focus();
      }
    };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [menu]);
  return (
    <div className="landing" ref={root}>
      <a className="skip-link" href="#landing-main">
        Skip to content
      </a>
      <header className="lp-header">
        <div className="lp-container lp-header-inner">
          <a className="lp-brand" href="/" aria-label="ExitPulse home">
            <span className="lp-brand-icon">
              <Activity size={23} />
            </span>
            ExitPulse<span className="lp-beta">BETA</span>
          </a>
          <nav className="lp-desktop-nav" aria-label="Landing navigation">
            <a href="#features">Why ExitPulse</a>
            <a href="#how-it-works">How it works</a>
            <a href="#questions">FAQs</a>
          </nav>
          <div className="lp-header-actions">
            <div className="lp-theme" role="group" aria-label="Appearance">
              {(
                [
                  { value: "light", icon: Sun },
                  { value: "dark", icon: Moon },
                  { value: "system", icon: Monitor },
                ] as const
              ).map(({ value, icon: Icon }) => (
                <button
                  key={value}
                  aria-label={`${value[0].toUpperCase() + value.slice(1)} theme`}
                  aria-pressed={theme === value}
                  onClick={() => setTheme(value)}
                >
                  <Icon size={15} />
                </button>
              ))}
            </div>
            <a className="lp-button lp-button-small" href="/app">
              Open app <ArrowUpRight size={15} />
            </a>
            <button
              className="lp-menu-button"
              ref={menuButton}
              aria-label={menu ? "Close navigation" : "Open navigation"}
              aria-expanded={menu}
              aria-controls="landing-mobile-nav"
              onClick={() => setMenu(!menu)}
            >
              {menu ? <X size={21} /> : <Menu size={21} />}
            </button>
          </div>
        </div>
        {menu && (
          <nav
            id="landing-mobile-nav"
            className="lp-mobile-nav"
            aria-label="Mobile landing navigation"
          >
            {[
              ["#features", "Why ExitPulse"],
              ["#how-it-works", "How it works"],
              ["#questions", "FAQs"],
            ].map(([href, label]) => (
              <a href={href} key={href} onClick={() => setMenu(false)}>
                {label}
                <ArrowUpRight size={16} />
              </a>
            ))}
          </nav>
        )}
      </header>

      <main id="landing-main">
        <section className="lp-hero lp-container">
          <div className="lp-hero-copy">
            <a className="lp-testnet" href="#proof">
              <span />
              Base Sepolia + Lasna testnet <ArrowUpRight size={12} />
            </a>
            <h1>
              Withdraw as
              <br />
              <span>liquidity returns.</span>
            </h1>
            <p className="lp-hero-description">
              ExitPulse groups withdrawal requests so available liquidity is
              shared proportionally. You can claim a partial fill while the rest
              of your shares stays queued.
            </p>
            <div className="lp-hero-actions">
              <a className="lp-button" href="/app">
                Open the app <ArrowUpRight size={18} />
              </a>
              <a className="lp-text-link" href="#how-it-works">
                How withdrawals work <ArrowDown size={16} />
              </a>
            </div>
            <div className="lp-hero-notes">
              <span>
                <ShieldCheck size={15} />
                Assets stay on Base
              </span>
              <span>
                <Wallet size={15} />
                You choose when to claim
              </span>
            </div>
            <div className="lp-powered">
              <span>BUILT WITH</span>
              <span className="lp-base-word">
                <i />
                Base
              </span>
              <span className="lp-powered-plus">+</span>
              <span className="lp-reactive-word">
                <Zap size={18} />
                Reactive
              </span>
            </div>
          </div>

          <div
            className={`lp-model ${repaid > 0 ? "has-liquidity" : ""}`}
            aria-label="Interactive proportional settlement model"
          >
            <div className="lp-model-heading">
              <span>
                <Activity size={17} />
                Withdrawal example
              </span>
              <span className="lp-model-label">INTERACTIVE MODEL</span>
            </div>
            <div className="lp-flow" aria-hidden="true">
              <div className="lp-flow-grid" />
              <svg
                className="lp-flow-paths"
                viewBox="0 0 500 180"
                preserveAspectRatio="none"
              >
                <path
                  className="lp-path-track"
                  d="M75 105 C150 105 155 45 250 45 S350 105 425 105"
                />
                <path
                  className="lp-path-signal"
                  d="M75 105 C150 105 155 45 250 45 S350 105 425 105"
                />
              </svg>
              <div className="lp-flow-node lp-node-base">
                <div>
                  <Layers3 size={23} />
                </div>
                <strong>Vault shares</strong>
                <small>BASE</small>
              </div>
              <div className="lp-flow-node lp-node-reactive">
                <div>
                  <Zap size={26} />
                  <span className="lp-pulse-ring" />
                </div>
                <strong>Liquidity meets demand</strong>
                <small>REACTIVE</small>
              </div>
              <div className="lp-flow-node lp-node-claim">
                <div>
                  <Wallet size={23} />
                </div>
                <strong>Funded claims</strong>
                <small>BASE</small>
              </div>
            </div>
            <div className="lp-model-body">
              <div className="lp-cohort-heading">
                <span>
                  <i />
                  Alice and Bob's cohort
                </span>
                <span>100 shares</span>
              </div>
              {[
                ["Alice", 60, "A"],
                ["Bob", 40, "B"],
              ].map(([name, share, initial]) => (
                <div className="lp-person" key={name}>
                  <span className={`lp-avatar lp-avatar-${initial}`}>
                    {initial}
                  </span>
                  <div className="lp-person-info">
                    <div>
                      <strong>{name}</strong>
                      <span>{share}% of cohort</span>
                    </div>
                    <div className="lp-person-track">
                      <span style={{ width: `${repaid}%` }} />
                    </div>
                  </div>
                  <div className="lp-entitlement">
                    <strong>
                      {Number(((repaid * Number(share)) / 100).toFixed(2))}
                    </strong>
                    <small>dUSD ready</small>
                  </div>
                </div>
              ))}
              <div className="lp-liquidity-control">
                <label htmlFor="landing-liquidity">
                  Available liquidity{" "}
                  <output htmlFor="landing-liquidity">
                    {repaid} <span>/ 100 dUSD</span>
                  </output>
                </label>
                <input
                  id="landing-liquidity"
                  aria-label="Available liquidity"
                  type="range"
                  min="0"
                  max="100"
                  step="25"
                  value={repaid}
                  onChange={(event) => setRepaid(Number(event.target.value))}
                  style={{ "--fill": `${repaid}%` } as React.CSSProperties}
                />
                <div className="lp-range-ticks">
                  <span>0</span>
                  <span>25</span>
                  <span>50</span>
                  <span>75</span>
                  <span>100</span>
                </div>
              </div>
              <div className="lp-model-action">
                <button
                  className="lp-model-repay"
                  disabled={repaid === 100}
                  onClick={() => setRepaid(repaid === 0 ? 25 : 100)}
                >
                  {repaid === 100 ? (
                    <>
                      <Check size={16} />
                      Fully funded
                    </>
                  ) : (
                    <>
                      {repaid === 0
                        ? "Try a 25 dUSD repayment"
                        : "Add the remaining liquidity"}
                      <ArrowRight size={16} />
                    </>
                  )}
                </button>
                <button
                  className="lp-model-reset"
                  onClick={() => setRepaid(0)}
                  aria-label="Reset liquidity model"
                >
                  <RotateCcw size={16} />
                </button>
              </div>
              <p className="lp-model-status" aria-live="polite">
                {repaid === 0
                  ? "Waiting for liquidity. All 100 shares remain queued."
                  : repaid === 100
                    ? "Alice can claim 60 dUSD and Bob can claim 40."
                    : `${repaid} dUSD is ready to claim; ${100 - repaid} shares remain queued.`}
              </p>
            </div>
            <div className="lp-model-footer">
              <span className="lp-simulation-dot" />
              Illustrative 1:1 fixture · no wallet transactions
            </div>
          </div>
        </section>

        <div className="lp-principles lp-container">
          <span>
            WHEN LIQUIDITY
            <br />
            BECOMES AVAILABLE
          </span>
          <div>
            <Layers3 size={19} />
            <p>
              Proportional fills<strong>Based on requested shares.</strong>
            </p>
          </div>
          <div>
            <LockKeyhole size={19} />
            <p>
              Reserved assets<strong>Claims backed by reserved funds.</strong>
            </p>
          </div>
          <div>
            <Network size={19} />
            <p>
              Reactive execution<strong>Callbacks request settlement.</strong>
            </p>
          </div>
        </div>

        <section id="features" className="lp-section lp-container lp-reveal">
          <div className="lp-section-top">
            <div>
              <p className="lp-eyebrow">PROPORTIONAL SETTLEMENT</p>
              <h2>
                Available liquidity,
                <br />
                shared proportionally.
              </h2>
            </div>
            <p>
              You can claim a partial fill
              <br /> before the remaining shares settle.
            </p>
          </div>
          <div className="lp-feature-layout">
            <div
              className="lp-feature-choices"
              aria-label="Explore ExitPulse features"
            >
              {features.map((item, index) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    className={feature === index ? "is-selected" : ""}
                    onClick={() => setFeature(index)}
                    aria-pressed={feature === index}
                  >
                    <span className="lp-feature-icon">
                      <Icon size={21} />
                    </span>
                    <span>
                      <small>0{index + 1}</small>
                      <strong>{item.label}</strong>
                    </span>
                    <ArrowUpRight size={18} />
                  </button>
                );
              })}
            </div>
            <div className="lp-feature-detail" aria-live="polite">
              <div className="lp-feature-art" key={feature}>
                {feature === 0 ? (
                  <div className="lp-fair-art">
                    <div className="lp-fair-column">
                      <span>ALICE / 60%</span>
                      <div>
                        <i style={{ height: "60%" }} />
                      </div>
                      <strong>
                        15 <small>dUSD</small>
                      </strong>
                    </div>
                    <div className="lp-fair-equals">
                      <span>25 dUSD</span>
                      <ArrowDown size={21} />
                      <small>ONE PARTIAL FILL</small>
                    </div>
                    <div className="lp-fair-column">
                      <span>BOB / 40%</span>
                      <div>
                        <i style={{ height: "40%" }} />
                      </div>
                      <strong>
                        10 <small>dUSD</small>
                      </strong>
                    </div>
                  </div>
                ) : feature === 1 ? (
                  <div className="lp-custody-art">
                    <div>
                      <span className="lp-base-dot" />
                      BASE<small>YOUR ASSETS</small>
                    </div>
                    <p>
                      <Layers3 size={25} />
                      <span className="lp-mini-line" />
                      <LockKeyhole size={27} />
                      <span className="lp-mini-line" />
                      <Wallet size={25} />
                    </p>
                    <span className="lp-signal-line">
                      Demand + liquidity signals <ArrowRight size={14} />{" "}
                      <Zap size={14} /> Reactive
                    </span>
                  </div>
                ) : (
                  <div className="lp-trace-art">
                    {[
                      ["01", "Queue snapshot", "Sealed demand"],
                      ["02", "Liquidity signal", "Available capacity"],
                      ["03", "Callback applied", "Assets reserved"],
                    ].map(([n, label, detail]) => (
                      <div key={n}>
                        <span>{n}</span>
                        <strong>
                          {label}
                          <small>{detail}</small>
                        </strong>
                        <CircleCheck size={18} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="lp-feature-description">
                <h3>{sectionTitle.title}</h3>
                <p>{sectionTitle.text}</p>
              </div>
            </div>
          </div>
          <p className="lp-fairness-note">
            <ShieldCheck size={15} />
            Fairness applies within ExitPulse cohorts. Other vault shareholders
            can withdraw outside the queue and compete for liquidity.
          </p>
        </section>

        <section id="how-it-works" className="lp-how-section lp-reveal">
          <div className="lp-container lp-how-grid">
            <div>
              <p className="lp-eyebrow">THE WITHDRAWAL PROCESS</p>
              <h2>
                How your withdrawal
                <br />
                works.
              </h2>
              <p className="lp-how-intro">
                After you request an exit, Reactive checks
                <br /> when the source can fulfill it.
              </p>
              <a href="/app" className="lp-text-link">
                Explore the workspace <ArrowUpRight size={16} />
              </a>
            </div>
            <div className="lp-steps">
              {steps.map((item, index) => (
                <div
                  className={`lp-step ${step === index ? "is-active" : ""}`}
                  key={item.title}
                >
                  <button
                    onClick={() => setStep(index)}
                    aria-expanded={step === index}
                    aria-controls={`landing-step-${index}`}
                  >
                    <span>0{index + 1}</span>
                    <strong>{item.title}</strong>
                    <ArrowUpRight size={19} />
                  </button>
                  <div id={`landing-step-${index}`} hidden={step !== index}>
                    <p>{item.text}</p>
                    <span className="lp-step-detail">
                      <StepIcon size={14} />
                      {item.detail}
                    </span>
                  </div>
                </div>
              ))}
              <div className="lp-step-route">
                <span className={step === 0 ? "is-current" : ""}>Base</span>
                <span className="lp-route-dots" />
                <span className={step === 1 ? "is-current" : ""}>
                  <Zap size={13} />
                  Reactive
                </span>
                <span className="lp-route-dots" />
                <span className={step === 2 ? "is-current" : ""}>Base</span>
              </div>
            </div>
          </div>
        </section>

        <section id="proof" className="lp-proof lp-container lp-reveal">
          <div className="lp-proof-heading">
            <span className="lp-proof-check">
              <ShieldCheck size={26} />
            </span>
            <p className="lp-eyebrow">VERIFIED TESTNET RESULTS</p>
            <h2>
              100 dUSD claimed
              <br />
              from two fills.
            </h2>
            <p>
              Alice and Bob used separate controllers. The test followed their
              shares
              <br className="lp-desktop-break" /> from the queue through
              settlement and claims.
            </p>
          </div>
          <div className="lp-proof-grid">
            <div>
              <span>COHORT SHARES</span>
              <strong>
                60 <i>/</i> 40
              </strong>
              <p>Two distinct controllers</p>
            </div>
            <div>
              <span>PARTIAL + FINAL FILLS</span>
              <strong>
                25 <i>+</i> 75
              </strong>
              <p>dUSD received on Base</p>
            </div>
            <div>
              <span>TOTAL CLAIMED</span>
              <strong>
                100 <small>dUSD</small>
              </strong>
              <p>Three verified claims</p>
            </div>
          </div>
          <div className="lp-proof-footer">
            <span>
              <i />
              Base Sepolia ↔ Reactive Lasna · test assets only
            </span>
            <a href="/trace/0xcd34c675e21d6ccebac776a8cfb8d286f110e20bc23b79aa233389dcad9eb8c7">
              Inspect the live trace <ExternalLink size={14} />
            </a>
          </div>
          <p className="lp-proof-note">
            This test covers settlement and claims. Latency measurements and
            deliberate live recovery tests are still pending.
          </p>
        </section>

        <section id="questions" className="lp-faq lp-container lp-reveal">
          <div>
            <p className="lp-eyebrow">QUESTIONS ABOUT EXITPULSE</p>
            <h2>
              Before you request
              <br />a withdrawal.
            </h2>
            <p>
              Check the testnet limits and what happens
              <br /> when liquidity runs short.
            </p>
          </div>
          <div className="lp-questions">
            {questions.map(([question, answer]) => (
              <details key={question}>
                <summary>
                  {question}
                  <ChevronDown size={18} />
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="lp-final lp-container lp-reveal">
          <div className="lp-final-mark" aria-hidden="true">
            <Activity />
          </div>
          <p className="lp-eyebrow">TRY EXITPULSE</p>
          <h2>
            Test a withdrawal
            <br />
            <span>with a partial fill.</span>
          </h2>
          <p>Use the Base Sepolia fixture to try the request and claim flow.</p>
          <a className="lp-button" href="/app">
            Open ExitPulse <ArrowUpRight size={18} />
          </a>
          <small>Live testnet · No real-value deposits</small>
        </section>
      </main>
      <footer className="lp-footer lp-container">
        <a className="lp-brand" href="/" aria-label="ExitPulse home">
          <Activity size={23} />
          ExitPulse
        </a>
        <span>Assets on Base. Automation on Reactive.</span>
        <div>
          <a href="/app">
            Open app <ArrowUpRight size={13} />
          </a>
          <a href="#landing-main">
            Back to top <ArrowUpRight size={13} />
          </a>
        </div>
      </footer>
    </div>
  );
}
