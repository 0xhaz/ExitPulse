# ExitPulse

ExitPulse is an opt-in withdrawal queue for ERC-4626 vault shares. A control loop carries demand and capacity signals from Base Sepolia to Reactive Lasna, then sends settlement callbacks to Base. When the source vault has redeemable liquidity, a callback fills the oldest eligible cohort. Members receive proportional fills and claim the underlying assets reserved for them.

The frontend includes an animated landing page, a dashboard with light/dark/system themes, withdrawal requests and partial claims, command traces, provider funding controls, and an SDK integration guide.

## Review guide

| Criterion | What to check | Where to look |
| --- | --- | --- |
| Execution | Actual Base origin events, Reactive transactions and the callbacks that reserve claimable assets | [Full-loop transaction evidence](#verified-event-to-callback-loops) and [deployed contracts](#public-testnet-deployment) |
| Integration | The Reactive contract joins demand and capacity, dispatches bounded settlement calls, and handles acknowledgments and retries | [Architecture](#architecture), [workflow](#withdrawal-workflow) and [reactive contract](contracts/src/ExitPulseReactive.sol) |
| Usefulness | A depositor can claim a funded partial exit while the remaining shares stay queued | [Partial-fill example](#partial-fill-example) and [limits](#limits) |
| Craft | Reproducible setup, readable contracts, traceable results, tested recovery paths and a typed SDK | [Run the app](#run-the-app), [verification](#verification), [code map](#code-map) and [SDK guide](packages/sdk/README.md) |

## Architecture

```mermaid
flowchart TB
    App["Web app / TypeScript SDK"] -->|"Prepare calls; wallet signs"| Wallet["User wallet"]

    subgraph Base["Base Sepolia · 84532"]
        Queue["ExitPulseQueue4626<br/>Escrow shares; reserve claims"]
        Vault["Existing ERC-4626 source<br/>Test fixture in this deployment"]
        Signal["LiquiditySignalAdapter<br/>Publish executable capacity"]
        Proxy["Reactive callback proxy"]
        Executor["SettlementExecutor<br/>Authenticate and deduplicate"]
        Queue -->|"Redeem escrowed shares"| Vault
        Vault -->|"Actual underlying assets"| Queue
        Vault -.->|"Fixture capacity updates"| Signal
        Proxy -->|"Authenticated callback"| Executor
        Executor -->|"settleHead"| Queue
    end

    subgraph Lasna["Reactive Lasna · 5318007"]
        Engine["ExitPulseReactive<br/>Join signals; dispatch; track ACKs"]
    end

    Wallet -->|"Approve queue as spender"| Vault
    Wallet -->|"Request exit; escrow shares"| Queue
    Queue -->|"Reserved asset payout"| Wallet
    Queue -.->|"QueueSnapshotV2"| Engine
    Signal -.->|"LiquiditySnapshotV2"| Engine
    Engine -.->|"Settlement callback via Reactive"| Proxy
    Executor -.->|"CommandResultV2 acknowledgment"| Engine
```

Solid arrows show user calls and asset operations on Base. Dotted arrows show capacity updates and control signals. The network boundary carries events and callback instructions; source shares and claim assets stay on Base. The wallet approves the source-share token with the queue as spender, then requests an exit from the queue.

The Reactive contract subscribes to the configured queue, signal adapter and executor. It caches sequenced demand and capacity snapshots and dispatches only when the head cohort is sealed, capacity reaches the cohort's share quantum, execution is unpaused, and no command is in flight. Each dispatch records the exact origin log identities and sequences.

After a callback, the executor publishes fresh snapshots and `CommandResultV2`. The engine waits for the acknowledged queue and liquidity sequences before dispatching again. A cron subscription handles bounded retries and refreshes while work remains; repeated failures suspend recovery. The executor stores completed outcomes so an identical retry acknowledges the existing result without redeeming twice.

The Base queue independently rechecks the head cohort, current redemption capacity, price floor and actual balance changes. A Reactive signal alone cannot create a funded claim. In the normal workflow, the engine initiates settlement through the callback; the depositor signs approval, request and claim transactions, with sealing handled separately.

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

## Deploy the frontend to Vercel

Import this repository with **Root Directory set to the repository root** (leave it empty or use `.`). The checked-in [vercel.json](vercel.json) selects Vite, builds the workspace and publishes **`apps/web/dist`**. A root-level `dist` directory is not produced.

The configured build copies the public testnet manifest before building, so the hosted app connects to the existing Base Sepolia / Lasna deployment. It also generates the SDK downloads. Route rewrites let `/app`, `/exits`, `/operator`, `/benchmarks`, `/sdk` and `/trace/:commandId` load directly or after a refresh; static assets and the manifest retain their own paths.

The two optional frontend environment variables are:

```env
VITE_BASE_RPC_URL=https://sepolia.base.org
VITE_LASNA_RPC_URL=https://lasna-rpc.rnk.dev/
```

Apply overrides to the desired Production/Preview environments and redeploy after changes. Both values already have public defaults. Deployment-tool account settings and private keys are not needed in Vercel.

For `STATIC_BUILD_NO_OUT_DIR`, check that Vercel uses the latest commit containing `vercel.json` and the repository root. Remove a stale `dist` Output Directory override, or set it to `apps/web/dist`, then redeploy.

## Public testnet deployment

The [deployment manifest](deployments/legacy.base-sepolia-lasna.json) contains all contract addresses, deployment blocks and code hashes for `legacy-9168c15b`.

| Component | Network | Address |
| --- | --- | --- |
| Source vault | Base Sepolia, 84532 | `0xc3d52e60ad6a6e7d8bba5edefd7385ca3d707a9a` |
| Exit queue | Base Sepolia, 84532 | `0x9168c15bada07612e5f795cc0676e102fd15284c` |
| Liquidity signal adapter | Base Sepolia, 84532 | `0x42dbedff8b32804ce6ffad33fbce2c9cf152ebe4` |
| Settlement executor | Base Sepolia, 84532 | `0xc1d2462b0b94a672be2966dde06d69a18ab3131d` |
| Callback proxy | Base Sepolia, 84532 | `0x476F44b11F5C942c58f4c8E3d0300E5710743585` |
| Reactive engine | Lasna, 5318007 | `0x40a201507aa0700ac9f9f3ed21504d89da53fc95` |

The November 18 testnet run completed a 60/40-share cohort with 25/75 dUSD fills and three claims totaling 100 dUSD. The app's trace view reads the on-chain event history. This baseline does not establish live latency distributions or mainnet readiness. Benchmarks remain **Not measured**.

## Verified event-to-callback loops

These historical transactions belong to cohort **1** of the deployed protocol, not the browser simulation or the separate diagnostic ping. Open the receipt logs and match the command ID across the Lasna dispatch and Base result. Token amounts use six decimals: `25000000` is 25 dUSD.

### First fill: 25 dUSD

Command ID: `0xcd34c675e21d6ccebac776a8cfb8d286f110e20bc23b79aa233389dcad9eb8c7`.

| Step | Network | Transaction | Receipt evidence |
| --- | --- | --- | --- |
| Sealed demand | Base Sepolia | [0x93c092…70fa7](https://sepolia.basescan.org/tx/0x93c092a2697faa006eedc7b220cf3df996399c9aa8b6342db8662823bbb70fa7) | `QueueSnapshotV2`: queue sequence 4, cohort 1, 100 pending shares, sealed |
| Capacity update | Base Sepolia | [0x686ecb…2ceec](https://sepolia.basescan.org/tx/0x686ecb2fe584ba6c8f52c4c12707e92151e9d7b86e97f7332fc6aa719882ceec) | `LiquiditySnapshotV2`: liquidity sequence 7, 25 executable shares |
| Reactive transaction | Lasna | [0xc07af7…a2763](https://lasna.reactscan.net/tx/0xc07af723cebf897de8e053f07c5b40a5ca79395ef0c09bf600a1102046aa2763) | `CallbackDispatched`: the command above, queue sequence 4 and liquidity sequence 7 |
| Base callback and fill | Base Sepolia | [0xb20849…ae3c](https://sepolia.basescan.org/tx/0xb20849916bec32afa2a293270ece67ee66d855182ecaf10fcd620d0ab6c3ae3c) | `CohortFulfilled`: 25 shares redeemed, 25 dUSD received; `CommandResultV2`: Applied, subsequent sequences 5 and 9 |

### Final fill: 75 dUSD

Command ID: `0x12befd71e96945a778acb5cb3bf314fb4bb4137b3ab22cf0d9ef2389fc531ffb`.

| Step | Network | Transaction | Receipt evidence |
| --- | --- | --- | --- |
| Updated demand | Base Sepolia | [0xacb5c7…4dc73](https://sepolia.basescan.org/tx/0xacb5c7e5a0e8f95af41dd55355998b458bc89454688a4b47f56b6682e2f4dc73) | `QueueSnapshotV2`: queue sequence 6, 75 pending shares; this transaction also contains Alice's first claim |
| Capacity update | Base Sepolia | [0xa8e92d…2968](https://sepolia.basescan.org/tx/0xa8e92d2cf0077441cc996cd54259c3407b16a11d64d6135d2e687e6348e02968) | `LiquiditySnapshotV2`: liquidity sequence 10, 75 executable shares |
| Reactive transaction | Lasna | [0xe5bf50…fea1c](https://lasna.reactscan.net/tx/0xe5bf50f17eba4d1c3fc347058813309be7ea36db091c07bc37a51f02eeafea1c) | `CallbackDispatched`: the command above, queue sequence 6 and liquidity sequence 10 |
| Base callback and fill | Base Sepolia | [0xd22386…cad4](https://sepolia.basescan.org/tx/0xd22386ab5f27f494e5591a6a2170c9bf36692f74b91f2ffc883c3c1fcf03cad4) | `CohortFulfilled`: 75 shares redeemed, 75 dUSD received; cumulative proceeds reach 100 dUSD |

Claim receipts: [Alice's first 15 dUSD](https://sepolia.basescan.org/tx/0xacb5c7e5a0e8f95af41dd55355998b458bc89454688a4b47f56b6682e2f4dc73), [Alice's remaining 45 dUSD](https://sepolia.basescan.org/tx/0x9b3932a85191cb6269e1d30715e574fa9b2be65319f51e87b0bf1a827af421af), and [Bob's 40 dUSD](https://sepolia.basescan.org/tx/0x0a170dacf7282d68da87fa5262c6129c11b3a2eac5f62c7ea2fd46a2e47d42bc). Claims draw cumulative cohort entitlements and may cover multiple fills.

For the app view, load the testnet manifest and open `/trace/0xcd34c675e21d6ccebac776a8cfb8d286f110e20bc23b79aa233389dcad9eb8c7`. History indexing is paginated and may take time; an incomplete trace is not evidence that a transaction failed.

## Withdrawal workflow

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Queue as Queue (Base)
    participant Vault as Source vault (Base)
    participant Signal as Signal adapter (Base)
    participant Engine as Reactive engine (Lasna)
    participant Executor as Executor (Base)

    User->>Vault: Approve queue as spender
    User->>Queue: Request exit and escrow shares
    Note over User,Queue: Seal after delay<br/>or when a cap is reached
    Queue-->>Engine: QueueSnapshotV2 (sealed)
    Note over Vault,Signal: Fixture repayment<br/>or explicit capacity refresh
    Signal-->>Engine: LiquiditySnapshotV2
    Engine->>Engine: Check demand<br/>and capacity
    Engine-->>Executor: Callback via Base proxy
    Executor->>Queue: settleHead with command ID and share cap
    Queue->>Vault: Redeem bounded shares
    Vault-->>Queue: Actual assets received
    Queue->>Queue: Reserve proceeds<br/>for cohort claims
    Executor->>Queue: Publish queue snapshot
    Queue-->>Engine: Updated QueueSnapshotV2
    Executor->>Signal: Publish capacity snapshot
    Signal-->>Engine: Updated LiquiditySnapshotV2
    Executor-->>Engine: CommandResultV2 (ACK)
    Note over Queue,Engine: Wait for both acknowledged snapshot sequences
    User->>Queue: Claim funded entitlement
    Queue-->>User: Reserved assets on Base
    Note over User,Queue: Unfilled shares stay queued<br/>after a partial claim
```

The diagram shows a successful fill. Event delivery may arrive in a different order; command IDs and sequence barriers control correlation. Sealing is permissionless after the five-second window and still requires a transaction; a full cohort can seal during a request. The depositor does not submit the settlement callback.

1. The user approves an exact amount of source-vault shares, then requests an exit. The queue holds those shares.
2. The cohort seals after its delay or when a cap is reached. Sealing requires a transaction.
3. Queue and capacity events update the Reactive engine. Eligible demand and available capacity produce a settlement callback.
4. The Base executor redeems shares and reserves the actual assets received. Partial fills leave the remaining shares queued.
5. Each member claims their funded amount on Base. Reserved Base claims do not require a Lasna request.

### Partial-fill example

In the deployed lossless test fixture, Alice requests 60 shares and Bob requests 40 in the same cohort. Their shares of each fill remain 60% and 40%.

| Stage | Cohort proceeds received | Alice entitlement from that fill | Bob entitlement from that fill | Cohort shares still pending |
| --- | ---: | ---: | ---: | ---: |
| Demand sealed; no capacity | 0 dUSD | 0 dUSD | 0 dUSD | 100 |
| First fill | 25 dUSD | 15 dUSD | 10 dUSD | 75 |
| Second fill | 75 dUSD | 45 dUSD | 30 dUSD | 0 |
| Total | 100 dUSD | 60 dUSD | 40 dUSD | 0 |

Alice claims 15 before the second fill; Bob waits and claims his accumulated 40 afterward. Each can choose when to claim reserved assets. Amounts come from actual redemption proceeds, so this fixture's one-to-one price does not guarantee the same return from another vault.

### Limits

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

## Code map

| Path | Responsibility |
| --- | --- |
| [ExitPulseQueue4626.sol](contracts/src/ExitPulseQueue4626.sol) | Share custody, cohort membership, FIFO settlement, price floor, proceeds and claims |
| [ExitPulseReactive.sol](contracts/src/ExitPulseReactive.sol) | Event subscriptions, demand/capacity join, callback dispatch, acknowledgment barriers and recovery |
| [LiquiditySignalAdapter.sol](contracts/src/LiquiditySignalAdapter.sol) | Capacity snapshots for the configured source and queue |
| [SettlementExecutor.sol](contracts/src/SettlementExecutor.sol) | Callback authentication, stored outcomes and duplicate handling |
| [apps/web/src](apps/web/src) | Landing page, withdrawal UI, trace, operator controls and SDK page |
| [packages/sdk](packages/sdk) | Typed reads, deployment checks, transaction preparation and integration examples |
| [contracts/test](contracts/test), [tests](tests) | Contract properties, recovery scenarios, deployment checks and browser workflows |

## Submission assets

- Public repository: [github.com/0xhaz/ExitPulse](https://github.com/0xhaz/ExitPulse).
- Deployed addresses and full-loop transaction links: above, with the complete address configuration in the [manifest](deployments/legacy.base-sepolia-lasna.json).
- Demo video: recording/upload pending. The required cut is **under three minutes**; shortened waits should be labeled and browser simulation footage kept distinct from testnet transactions.

Generated logs, screenshots and evidence stay local. Internal planning, walkthroughs, deployment journals, account configuration and environment files are excluded from the submission repository. Local public-network deployment tools require operator account settings that are intentionally not included. Third-party attribution is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
