# ExitPulse SDK

`@exitpulse/sdk` prepares calls to an existing ExitPulse legacy ERC-4626 queue. Version 0.1.0 supports the current Base Sepolia manifest and local test fixtures. It does not support mainnet or register vaults with the app.

The package has no signer and never broadcasts a transaction. It reads positions, checks Base contract relationships and units, and simulates calls before returning unsigned transaction data. Your wallet handles signing and fees.

## Install

This version is distributed as a local tarball. It has not been published to npm.

From the ExitPulse repository:

```sh
pnpm sdk:pack
pnpm test:sdk-package
```

Download `exitpulse-sdk-0.1.0.tgz` from the app's SDK page, or copy it from `apps/web/public/downloads/`. In the integrating project, install that file and Viem:

```sh
pnpm add ./exitpulse-sdk-0.1.0.tgz viem@2.58.0
```

The tarball contains JavaScript and TypeScript declarations. It does not require the private `@exitpulse/shared` workspace package. Node and browser projects with an ESM toolchain can import it.

## Connect to a deployed queue

Serve the app over HTTP(S), replace `appOrigin` with its actual origin, and fetch a manifest from a source you trust. The current app serves its selected deployment at `/deployment.json`.

```ts
import { createPublicClient, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import { createExitPulseSdk, getExitPulseLinks } from '@exitpulse/sdk';

const appOrigin = 'http://localhost:5173'; // Use your running app's actual origin.
const response = await fetch(new URL('/deployment.json', appOrigin));
if (!response.ok) throw new Error('Deployment manifest unavailable');

const publicClient = createPublicClient({
  chain: baseSepolia,
  transport: http('https://sepolia.base.org'),
});
const sdk = createExitPulseSdk({
  deployment: await response.json(),
  publicClient,
});
const verification = await sdk.verifyDeployment();
const links = getExitPulseLinks(appOrigin);
console.log(verification.queue, links.app);
```

`verifyDeployment()` checks the chain, Base bytecode presence, source/asset/queue/signal/executor relationships, provider and callback-sender bindings, decimals, request lot, minimum price and callback share cap at a rechecked block. It does not audit bytecode, approve a new source, check Lasna health, or prove a vault is solvent. Use the deployment manifest reviewed for your integration.

## Read an account and position

Amounts and cohort IDs are `bigint`. Never convert balances to JavaScript `number`.

```ts
const controller = '0x54812efcB8633224EdC32a268A7D580E0aBfB9Ae';
const account = await sdk.getAccount(controller);
const shares = sdk.parseShares('10', account.shares);
const queue = await sdk.getQueueState();
console.log(account.allowance, shares, queue.executableShares);

// Use the cohort returned by your request receipt, not a fixed demo ID.
const epoch = 2n;
const position = await sdk.getPosition(controller, epoch);
console.log(position.pendingShares, position.claimableAssets, position.paidAssets);
```

`parseShares()` enforces decimal precision, whole-share lots, the controller's supplied balance and the current cohort request limit. The preparation methods read the balance again. `getPosition()` also works for historical cohorts that have disappeared from the app's active-position list.

## Approve, then request

Use an already connected Viem wallet client on Base Sepolia. The wallet account must be the same controller used to prepare the call. This example sends two separate transactions after the user's approval.

```ts
const [controller] = await walletClient.getAddresses();
if (!controller) throw new Error('Connect a wallet');
if (await walletClient.getChainId() !== 84532) {
  throw new Error('Switch the wallet to Base Sepolia');
}

const account = await sdk.getAccount(controller);
const shares = sdk.parseShares('10', account.shares);
if (account.allowance < shares) {
  const approval = await sdk.prepareApproval(controller, shares);
  const hash = await walletClient.sendTransaction(approval);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('Approval reverted');
}

// Recheck the wallet's account and chain before each signature in your app.
const request = await sdk.prepareRequestExit(controller, shares);
const hash = await walletClient.sendTransaction(request);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
if (receipt.status !== 'success') throw new Error('Exit request reverted');
const epoch = sdk.getRequestEpoch(receipt, controller);
```

`getRequestEpoch()` decodes one matching `ExitRequested` event from a successful receipt, checking the configured queue, sender and controller. Fetch the receipt from your chain-checked public client; the decoder does not independently verify canonicality. It uses the repository's generated ABI. Approval is for source shares, not the underlying asset. Requesting an exit transfers those shares into the queue; unredeemed shares remain exposed to source-vault risks. Policy 0 is the only supported policy, and requests cannot be canceled.

For mature open cohorts, `sdk.prepareSeal(controller, epoch)` prepares the permissionless seal transaction. The contract enforces its five-second delay. Simulation rejects an early or invalid seal.

## Claim reserved assets

```ts
const position = await sdk.getPosition(controller, epoch);
if (position.claimableAssets > 0n) {
  const claim = await sdk.prepareClaim(controller, epoch);
  // Recheck the connected account and chain, then ask the wallet to sign.
  const hash = await walletClient.sendTransaction(claim);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('Claim reverted');
}
```

By default, a claim pays the controller all assets currently claimable for that cohort. To choose an amount or receiver, pass `{ assets, receiver }` as the third argument. Claim amounts use asset base units. Claims use Base only, so a Lasna RPC outage does not block preparation for assets already reserved on Base. A Base outage, claim pause or invalid deployment still prevents preparation.

Every prepare method repeats the Base verification and simulates with `eth_call`. It returns `{ account, to, data, value: 0n, chainId: 84532 }`. Simulation is a read, not a reservation or guaranteed execution. State and gas prices can change before signing or inclusion. Revalidate the wallet account/chain and inspect its fee quote before each signature. Wait for a successful receipt before treating an action as complete.

## API

| Method | Purpose |
|---|---|
| `verifyDeployment()` | Check Base wiring, units and the verification block |
| `getAccount(controller)` | Read source shares and queue allowance |
| `getPosition(controller, epoch)` | Read requested/pending shares and claimable/paid assets |
| `getQueueState()` | Read the head, escrow, reserves, capacity and request/settlement pauses |
| `getRequestEpoch(receipt, controller)` | Decode the actual cohort from the confirmed request |
| `parseShares(text, balance)` | Parse a whole-share request using deployment decimals |
| `prepareApproval(controller, shares)` | Simulate exact source-share approval |
| `prepareRequestExit(controller, shares)` | Simulate a policy-0 exit after approval |
| `prepareSeal(controller, epoch)` | Simulate sealing a mature cohort |
| `prepareClaim(controller, epoch, options?)` | Simulate a claim to the selected receiver |
| `getExitPulseLinks(appOrigin, commandId?)` | Build app, exits, SDK and trace links |

Links open the deployment already configured in that app. They do not import a vault address or change its manifest. A wallet remains necessary for the receiving app's account-specific views.

## Onboard an existing vault

You do not need to create a new yield-generating vault. You do need an ExitPulse deployment configured for a reviewed source. The current frontend loads one manifest and has no public vault-registration API or multi-vault selector.

1. Check the source's ERC-4626 behavior, transferable shares, asset/decimals, redemption fees, pauses and capacity as seen by the queue address. Async requests, cooldowns, nontransferable shares and unusual token behavior need a dedicated adapter or remain unsupported. The current queue supports share decimals from 6 to 18 and whole-share requests.
2. Design the capacity signal. The demo source calls `publishSnapshot()` after mutations. Existing sources may need a source-event integration or explicit refresh calls. The engine does not automatically subscribe to every vault event. Its bounded refresh fallback can suspend after six no-progress refreshes and needs recovery; it is not continuous monitoring of arbitrary vaults.
3. Select the immutable asset-per-share floor, share cap and callback gas after source-specific testing. A falling rate can block the FIFO head. The floor is in underlying asset units per share, not a dollar-value guarantee. There is no floor override or cancellation for existing requests.
4. Deploy and wire a queue, signal adapter, engine and executor for that source/asset. Keep provider reserves funded, pin dependencies and save actual deployment blocks and addresses. The current SDK/manifest only supports Base Sepolia; mainnet deployment support is not implemented.
5. Test partial/final fills, actual proceeds, claim permissions, stale signals, callbacks, retries, source failures and provider debt. Review contract security before accepting real funds. Submit the reviewed manifest to the app maintainer for configuration; downloading the SDK does not list a vault.

The current tested deployment is a lossless test fixture. It is not evidence that any other vault is compatible. No SDK function can bypass source withdrawal restrictions, recover stolen assets, or guarantee low network fees.

## Build and test

```sh
pnpm sdk:build
pnpm test
pnpm sdk:pack
```

See the app's `/sdk` page for the download and current manifest link. Viem documents [read-only calls](https://viem.sh/docs/actions/public/call), [transaction signing](https://viem.sh/docs/actions/wallet/sendTransaction), and [receipt waiting](https://viem.sh/docs/actions/public/waitForTransactionReceipt).
