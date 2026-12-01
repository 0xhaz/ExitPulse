# ExitPulse

ExitPulse is an opt-in withdrawal queue for ERC-4626 vault shares. A control loop carries demand and capacity signals from Base Sepolia to Reactive Lasna, then sends settlement callbacks to Base. When the source vault has redeemable liquidity, a callback fills the oldest eligible cohort. Members receive proportional fills and claim the underlying assets reserved for them.

The frontend includes an animated landing page, a dashboard with light/dark/system themes, withdrawal requests and partial claims, command traces, provider funding controls, and an SDK integration guide.

## Run the app

Use Node **24.22.3** and pnpm **9.12.2**:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed by Vite. The landing page is at `/`; **Open app** leads to `/app`. The other app routes are `/exits`, `/trace/:commandId`, `/operator`, `/sdk`, and `/benchmarks`. SDK appears immediately after Operator in the menu.

No environment file is required. Without `apps/web/public/deployment.json`, the dashboard runs a labeled local simulation. Simulated actions do not send transactions.

To connect to the published testnet deployment, copy its public manifest before starting the server:

```sh
cp deployments/legacy.base-sepolia-lasna.json apps/web/public/deployment.json
pnpm dev:testnet
```

The app checks deployed bytecode and contract identities before enabling writes. Wallet actions require Base Sepolia, test ETH for gas, and source shares for withdrawal requests. The published source is a test fixture; connecting a wallet does not allocate shares. Approval and request are separate transactions. Claims withdraw only assets already reserved by settlement.

Public RPCs are the defaults: `https://sepolia.base.org` and `https://lasna-rpc.rnk.dev/`. Optional frontend overrides are `VITE_BASE_RPC_URL` and `VITE_LASNA_RPC_URL`. Export them in your shell before running the app, or keep a local environment file under `apps/web`. All `.env*` files are excluded from Git. Frontend variables are public browser configuration; never put secrets in them.

## Public testnet deployment

The [deployment manifest](deployments/legacy.base-sepolia-lasna.json) contains all contract addresses, deployment blocks and code hashes for `legacy-9168c15b`.

| Component | Network | Address |
| --- | --- | --- |
| Source vault | Base Sepolia, 84532 | `0xc3d52e60ad6a6e7d8bba5edefd7385ca3d707a9a` |
| Exit queue | Base Sepolia, 84532 | `0x9168c15bada07612e5f795cc0676e102fd15284c` |
| Settlement executor | Base Sepolia, 84532 | `0xc1d2462b0b94a672be2966dde06d69a18ab3131d` |
| Reactive engine | Lasna, 5318007 | `0x40a201507aa0700ac9f9f3ed21504d89da53fc95` |

The November 18 testnet run completed a 60/40-share cohort with 25/75 dUSD fills and three claims totaling 100 dUSD. The app's trace view reads the on-chain event history. This baseline does not establish live latency distributions or mainnet readiness. Benchmarks remain **Not measured**.

## How withdrawals work

1. The user approves an exact amount of source-vault shares, then requests an exit. The queue holds those shares.
2. The cohort seals after its delay or when a cap is reached. Sealing requires a transaction.
3. Queue and capacity events update the Reactive engine. Eligible demand and available capacity produce a settlement callback.
4. The Base executor redeems shares and reserves the actual assets received. Partial fills leave the remaining shares queued.
5. Each member claims their funded amount on Base. Reserved Base claims do not require a Lasna request.

Source liquidity and withdrawal rules still apply. ExitPulse cannot recover stolen assets, bypass a paused or insolvent vault, guarantee low gas fees, or guarantee an exit during congestion. Other shareholders can compete for source liquidity outside the queue.

The current configuration uses whole-share requests, at most eight controllers per cohort and eight active/unclaimed cohorts. Cohorts settle FIFO with price policy 0. A price below the immutable floor can block the queue. Requests cannot be canceled. There is no bridge, advance liquidity or insurance.

## SDK

Open `/sdk` to download `@exitpulse/sdk` 0.1.0, its integration guide and a complete TypeScript browser example. The SDK checks Base deployment wiring and units, reads account/cohort state, simulates calls, and returns unsigned approval, request, seal and claim transactions. Your connected wallet signs them.

```sh
pnpm sdk:pack
pnpm test:sdk-package
```

The package is generated under `apps/web/public/downloads/`; development and production builds generate it automatically. It is distributed as a tarball and has not been published to npm. See [the SDK guide](packages/sdk/README.md).

This preview supports the Base Sepolia legacy manifest and local fixtures. Another vault needs reviewed compatibility, source-specific signals, configured contracts and app configuration. The app currently loads one deployment; it has no automatic vault-registration API or multi-vault selector.

## Local contracts

Install Foundry **1.5.1**, then fetch pinned dependencies and compile:

```sh
pnpm contracts:install
pnpm contracts:build
pnpm abi:export
pnpm local:start
```

With Anvil running on port 8545, open another terminal:

```sh
pnpm local:deploy
pnpm local:demo
pnpm dev:local
```

Local deployment writes `deployments/local.json` and replaces the app's ignored deployment manifest. The demo runs a 60/40 cohort through 25/75 repayments and claims. Run it once after a fresh local deployment. Use only disposable local accounts.

`pnpm dev:local` selects loopback RPCs at ports 8545/9545 without an environment file. Local deployment uses a single-EVM transport fixture; `pnpm local:dual` runs the separate two-EVM scenario and owns its disposable nodes. Neither setup measures live network latency.

## Verification

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm test:sdk-package
pnpm contracts:test
pnpm test:ping
pnpm test:legacy
```

Browser tests require Anvil on port 8545 and an installed browser:

```sh
pnpm exec playwright install chromium --only-shell
pnpm test:e2e
```

Browser tests create disposable local deployments and overwrite the ignored app manifest. Restore the public testnet manifest afterward if needed. Tests cover public routes, themes, mobile navigation, SDK downloads, request validation, wallet approvals, partial fills, claims and provider recovery. CI also runs the independent two-EVM and disposable encrypted-wallet deployment checks.

The frozen [callback gas policy](deployments/legacy-gas-policy.json) uses a 1,000,000-gas limit, derived from a 17-case Base proxy fork matrix. `pnpm gas:proxy-fork` repeats that matrix; `pnpm gas:policy-check` reads current public dependencies without broadcasting. Source or dependency changes require revalidation. Local tests are not a security audit.

Generated logs, screenshots and evidence stay local. Internal planning, walkthroughs, deployment journals, account configuration and environment files are excluded from the submission repository. Local public-network deployment tools require operator account settings that are intentionally not included. Third-party attribution is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
