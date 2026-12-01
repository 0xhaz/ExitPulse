import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  CheckCircle2,
  Clipboard,
  Code2,
  ExternalLink,
  FileCode2,
  Layers3,
} from "lucide-react";
import "./sdk.css";

const methods = [
  [
    "verifyDeployment()",
    "Check Base contract wiring, units and the verification block.",
  ],
  ["getAccount(controller)", "Read source shares and queue allowance."],
  [
    "getPosition(controller, epoch)",
    "Read pending shares, claimable assets and paid amounts, including retired cohorts.",
  ],
  ["getQueueState()", "Read the head, escrow, reserves, capacity and pauses."],
  [
    "getRequestEpoch(receipt, controller)",
    "Decode the actual cohort from a successful request receipt.",
  ],
  [
    "parseShares(text, balance)",
    "Parse a whole-share amount using deployment decimals.",
  ],
  [
    "prepareApproval(controller, shares)",
    "Simulate exact source-share approval.",
  ],
  [
    "prepareRequestExit(controller, shares)",
    "Simulate a policy-0 request after approval confirms.",
  ],
  [
    "prepareSeal(controller, epoch)",
    "Simulate permissionless sealing after the cohort delay.",
  ],
  [
    "prepareClaim(controller, epoch, options?)",
    "Simulate a claim of currently reserved assets.",
  ],
  [
    "getExitPulseLinks(appOrigin, commandId?)",
    "Create app, exits, SDK and command-trace links.",
  ],
];

function CopyButton({
  value,
  label = "Copy code",
}: {
  value: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setError(false);
    } catch {
      setError(true);
    }
  }
  return (
    <div className="sdk-copy-control">
      <button className="sdk-copy" onClick={copy} aria-label={label}>
        {copied ? <Check size={14} /> : <Clipboard size={14} />}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      {error && (
        <small role="status">Select the text and copy it manually.</small>
      )}
    </div>
  );
}

export function SdkPage() {
  const [tab, setTab] = useState<"connect" | "request" | "claim">("connect");
  const manifestUrl = new URL("/deployment.json", window.location.origin).href;
  const snippets = {
    connect: `import { createPublicClient, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import { createExitPulseSdk } from '@exitpulse/sdk';

const response = await fetch(${JSON.stringify(manifestUrl)});
if (!response.ok) throw new Error('Manifest unavailable');
const publicClient = createPublicClient({
  chain: baseSepolia,
  transport: http('https://sepolia.base.org'),
});
const sdk = createExitPulseSdk({
  deployment: await response.json(), publicClient,
});
await sdk.verifyDeployment();`,
    request: `// Use your already connected Viem wallet client.
const [controller] = await walletClient.getAddresses();
if (!controller) throw new Error('Connect a wallet');
if (await walletClient.getChainId() !== 84532) {
  throw new Error('Switch to Base Sepolia');
}
const state = await sdk.getAccount(controller);
const shares = sdk.parseShares('10', state.shares);
if (state.allowance < shares) {
  const approval = await sdk.prepareApproval(controller, shares);
  const hash = await walletClient.sendTransaction(approval);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('Approval reverted');
}
// Recheck account and chain before each signature.
const request = await sdk.prepareRequestExit(controller, shares);
const hash = await walletClient.sendTransaction(request);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
const epoch = sdk.getRequestEpoch(receipt, controller);`,
    claim: `// Use the actual epoch from your request receipt.
const position = await sdk.getPosition(controller, epoch);
if (position.claimableAssets > 0n) {
  const claim = await sdk.prepareClaim(controller, epoch);
  // Recheck wallet account and chain before signing.
  const hash = await walletClient.sendTransaction(claim);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('Claim reverted');
}
// Read getPosition() again to confirm paid and pending amounts.`,
  };
  return (
    <div className="sdk-page">
      <section className="page-heading">
        <div className="eyebrow">DEVELOPER GUIDE</div>
        <div className="sdk-heading-row">
          <div>
            <h1>Connect with the SDK</h1>
            <p>
              Read an ExitPulse queue and prepare withdrawal transactions from
              your own app.
            </p>
          </div>
          <span className="sdk-version">v0.1.0 · Testnet</span>
        </div>
      </section>
      <div className="sdk-layout">
        <aside className="sdk-contents" aria-label="SDK guide contents">
          <span>ON THIS PAGE</span>
          <a href="#sdk-install">Install the package</a>
          <a href="#sdk-quickstart">Connect and use</a>
          <a href="#sdk-api">API reference</a>
          <a href="#sdk-vaults">Connect an existing vault</a>
          <a href="#sdk-limits">Current limits</a>
          <div>
            <Code2 size={20} />
            <p>
              Unsigned transactions.
              <br />
              Your wallet signs.
            </p>
          </div>
        </aside>
        <div className="sdk-content">
          <section id="sdk-install" className="panel sdk-section">
            <div className="sdk-section-heading">
              <span className="sdk-step-number">01</span>
              <div>
                <h2>Install the package</h2>
                <p>
                  This preview is available as a downloadable package. It is not
                  published to npm.
                </p>
              </div>
            </div>
            <div className="sdk-downloads">
              <a
                className="primary-button"
                href="/downloads/exitpulse-sdk-0.1.0.tgz"
                download
              >
                <ArrowDownToLine size={16} />
                Download SDK <span>.tgz</span>
              </a>
              <a
                className="secondary-button"
                href="/downloads/sdk-guide.md"
                download
              >
                <FileCode2 size={16} />
                Full guide
              </a>
              <a
                className="secondary-button"
                href="/downloads/browser-example.ts"
                download
              >
                <Code2 size={16} />
                TypeScript example
              </a>
            </div>
            <div className="sdk-inline-code">
              <code>pnpm add ./exitpulse-sdk-0.1.0.tgz viem@2.58.0</code>
              <CopyButton
                value="pnpm add ./exitpulse-sdk-0.1.0.tgz viem@2.58.0"
                label="Copy install command"
              />
            </div>
            <p className="sdk-note">
              The package includes JavaScript and type declarations. The
              complete browser example checks the account and chain before every
              signature. Generate downloads from the repository with{" "}
              <code>pnpm sdk:pack</code>.
            </p>
          </section>

          <section id="sdk-quickstart" className="panel sdk-section">
            <div className="sdk-section-heading">
              <span className="sdk-step-number">02</span>
              <div>
                <h2>Connect to a deployed queue</h2>
                <p>
                  Load a reviewed manifest, then check the Base contract
                  relationships.
                </p>
              </div>
            </div>
            <div className="sdk-manifest">
              <span>THIS APP'S MANIFEST</span>
              <div>
                <a href="/deployment.json" target="_blank" rel="noreferrer">
                  {manifestUrl}
                  <ExternalLink size={13} />
                </a>
                <CopyButton value={manifestUrl} label="Copy manifest URL" />
              </div>
            </div>
            <div className="sdk-code-panel">
              <div className="sdk-code-toolbar">
                <div className="sdk-tabs" aria-label="SDK examples">
                  {(
                    [
                      ["connect", "Connect"],
                      ["request", "Request exit"],
                      ["claim", "Claim"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      aria-pressed={tab === value}
                      onClick={() => setTab(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <CopyButton
                  key={tab}
                  value={snippets[tab]}
                  label="Copy SDK example"
                />
              </div>
              <pre tabIndex={0}>
                <code>{snippets[tab]}</code>
              </pre>
            </div>
            <p className="sdk-note">
              Preparation verifies Base wiring and simulates with{" "}
              <code>eth_call</code>. It does not sign, broadcast or reserve an
              execution slot. Wait for successful receipts and recheck the
              wallet account, network and fee quote before signing. Amounts and
              cohort IDs use <code>bigint</code>.
            </p>
            <div className="sdk-callout">
              <CheckCircle2 size={18} />
              <p>
                Approval and exit requests are separate transactions. Requests
                move source shares into the queue. Claims withdraw assets that
                settlement has already reserved on Base.
              </p>
            </div>
          </section>

          <section id="sdk-api" className="panel sdk-section">
            <div className="sdk-section-heading">
              <span className="sdk-step-number">03</span>
              <div>
                <h2>API reference</h2>
                <p>Reads and simulated calls for the current legacy queue.</p>
              </div>
            </div>
            <div className="sdk-table-wrap">
              <table className="sdk-table">
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>What it does</th>
                  </tr>
                </thead>
                <tbody>
                  {methods.map(([name, description]) => (
                    <tr key={name}>
                      <td>
                        <code>{name}</code>
                      </td>
                      <td>{description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="sdk-note">
              Claims only need Base RPC access. <code>verifyDeployment()</code>{" "}
              checks Base wiring and units; it does not audit a vault or check
              Lasna funding and recovery. Links open the deployment already
              configured in the destination app.
            </p>
          </section>

          <section id="sdk-vaults" className="panel sdk-section">
            <div className="sdk-section-heading">
              <span className="sdk-step-number">04</span>
              <div>
                <h2>Connect an existing vault</h2>
                <p>
                  An existing vault can keep its strategy. It needs a reviewed
                  ExitPulse deployment.
                </p>
              </div>
            </div>
            <ol className="sdk-onboarding">
              <li>
                <strong>Check withdrawal compatibility</strong>
                <p>
                  Review transferable ERC-4626 shares, asset units, fees, pauses
                  and capacity for the queue address. Cooldowns and asynchronous
                  requests need a separate integration.
                </p>
              </li>
              <li>
                <strong>Provide capacity updates</strong>
                <p>
                  The demo source publishes snapshots after liquidity changes.
                  An existing vault needs event observation or refresh calls.
                  The fallback can suspend after six refreshes without progress.
                </p>
              </li>
              <li>
                <strong>Deploy and fund the contracts</strong>
                <p>
                  Configure the source, price floor, adapter, executor and
                  Reactive engine. Measure callback gas for that source, test
                  recovery and fund both providers.
                </p>
              </li>
              <li>
                <strong>Configure the reviewed manifest</strong>
                <p>
                  The current app loads one deployment. A public registration
                  API and multi-vault selector are not implemented. Downloading
                  the SDK does not list a vault automatically.
                </p>
              </li>
            </ol>
            <a className="sdk-doc-link" href="/downloads/sdk-guide.md" download>
              Read the integration requirements <ArrowRight size={15} />
            </a>
          </section>

          <section id="sdk-limits" className="sdk-limits">
            <Layers3 size={21} />
            <div>
              <h2>Current support</h2>
              <p>
                Base Sepolia legacy ERC-4626 queues, policy 0, whole-share lots
                and reviewed manifests. Mainnet and native ERC-7540 are not
                supported by this release. The tested source is a lossless
                lending fixture; other vaults need their own tests and security
                review. Price floors can block FIFO, requests cannot be
                canceled, and ExitPulse cannot bypass source withdrawal
                restrictions.
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
