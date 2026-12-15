# energy-attestation-sdk

[![npm version](https://img.shields.io/npm/v/energy-attestation-sdk?color=blue)](https://www.npmjs.com/package/energy-attestation-sdk)
[![npm downloads](https://img.shields.io/npm/dm/energy-attestation-sdk)](https://www.npmjs.com/package/energy-attestation-sdk)
[![CI](https://img.shields.io/github/actions/workflow/status/suno-finance/energy-attestation-sdk-js/ci.yml?label=CI)](https://github.com/suno-finance/energy-attestation-sdk-js/actions)
[![codecov](https://codecov.io/gh/suno-finance/energy-attestation-sdk-js/graph/badge.svg)](https://codecov.io/gh/suno-finance/energy-attestation-sdk-js)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org)
[![ethers v6](https://img.shields.io/badge/peer%20dep-ethers%20v6-purple)](https://docs.ethers.org/v6/)

TypeScript SDK for the **Energy Attestation Service** — an on-chain public good that enables any energy project to publicly attest energy data using the [Ethereum Attestation Service (EAS)](https://attest.org).

Website: [attest.energy](https://attest.energy)

---

## Table of Contents

- [What is this?](#what-is-this)
  - [How it works](#how-it-works)
  - [Key concepts](#key-concepts)
  - [Data model](#data-model)
- [Installation](#installation)
- [Compatibility (SDK 1.3.0 and registry v2)](#compatibility)
- [Quick Start](#quick-start)
- [Usage Examples](#usage-examples)
  - [Sequential attestations (IoT device loop)](#sequential-attestations-iot-device-loop)
  - [Correcting a previous attestation](#correcting-a-previous-attestation)
  - [Querying project state](#querying-project-state)
  - [Managing attesters](#managing-attesters)
  - [Querying indexed data (EnergyQuery)](#querying-indexed-data-energyquery)
    - [Checking the subgraph against the chain (integrity monitor)](#integrity-monitor)
  - [Registry v2: two-step ownership, suspension, attestation records](#registry-v2-two-step-ownership-suspension-attestation-records)
    - [Two-step project transfer](#project-transfer)
    - [Suspension and global totals](#suspension-and-global-totals)
    - [Decoding events and raw revert data](#decoding-events-and-reverts)
- [Registry v2 coverage (fit check)](#registry-v2-coverage-fit-check)
- [Configuration](#configuration)
  - [PrivateKeySDKConfig](#privatekeysdkconfig)
  - [SignerSDKConfig](#signersdkconfig)
  - [Transaction Fee Policy](#transaction-fee-policy)
  - [EnergyQueryConfig](#energyqueryconfig)
  - [Supported Networks](#supported-networks)
  - [Subgraph URLs](#subgraph-urls)
- [API Reference](#api-reference)
  - [Modules overview](#modules)
  - [sdk.watchers](#sdkwatchers)
  - [sdk.projects](#sdkprojects)
  - [sdk.attesters](#sdkattesters)
  - [sdk.attestations](#sdkattestations)
  - [sdk.read](#sdkread)
  - [Numeric types of ids](#numeric-types)
  - [EnergyQuery](#energyquery)
    - [Subgraph entity shapes](#subgraph-entity-shapes)
- [Gas Estimation](#gas-estimation)
- [Error Handling](#error-handling)
  - [Error types](#error-types)
  - [ConfigurationError conditions](#configurationerror-conditions)
  - [Common contract errors](#common-contract-errors)
- [Energy Types](#energy-types)
- [Utilities](#utilities)
- [Architecture](#architecture)
- [Security](#security)
- [License](#license)

---

## What is this?

The Energy Attestation Service provides a trustless, immutable ledger for energy generation and consumption data. Energy projects — solar farms, wind turbines, grid consumers, IoT devices — submit periodic readings that are permanently recorded on-chain via EAS attestations.

This SDK wraps the on-chain smart contracts so you can interact with the protocol from **Node.js backends**, **IoT devices**, and **browser dApps** without dealing with ABI encoding, contract addresses, or EAS internals.

### How it works

```
Your App / IoT Device
        │
        ▼
   EnergySDK            ← this package
        │
        ▼
   EAS (attest)          ← Ethereum Attestation Service
        │
        ▼
   Resolver              ← validates readings, checks authorization
        │
        ▼
   EnergyRegistry        ← permanent state: projects, watchers, energy totals
```

1. You initialize the SDK with a private key and an RPC endpoint.
2. You call `sdk.attestations.attest(...)` with your energy readings.
3. The SDK ABI-encodes the data and submits it to EAS on-chain.
4. EAS triggers the **Resolver**, which validates the data (authorization, timestamps, reading format).
5. If valid, the Resolver writes the results to the **EnergyRegistry** (permanent state).
6. The SDK parses the transaction receipt and returns the attestation UID.

### Key concepts

| Concept         | Description                                                                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Watcher**     | An organization or entity that owns energy projects (e.g., a utility company, a solar farm operator). Anyone can register as a watcher — it's permissionless.           |
| **Project**     | A specific energy generation site or consumption point under a watcher (e.g., "Solar Farm Alpha", "Building 7 Grid Import"). Each project has a fixed energy type.      |
| **Attester**    | A wallet authorized to submit energy readings for a project. Can be an IoT device, an auditor, or the project operator. Whitelisted per-project or per-watcher.         |
| **Attestation** | A set of energy readings for a time period, permanently recorded on-chain. Attestations form a **sequential chain** — each starts exactly where the previous one ended. |
| **Replacement** | Corrections are done by submitting a new attestation that references the old one (via `refUID`). The original stays on-chain for audit; totals update atomically.       |

### Data model

Each attestation contains:

| Field                    | Type        | Description                                                     |
| ------------------------ | ----------- | --------------------------------------------------------------- |
| `projectId`              | `uint64`    | The project these readings belong to                            |
| `readings`               | `uint256[]` | Energy per interval in **watt-hours** (Wh, not kWh)             |
| `readingIntervalMinutes` | `uint32`    | Minutes between each reading (e.g., `Interval.Hourly` = 60)     |
| `fromTimestamp`          | `uint64`    | Start of the reporting period (Unix seconds)                    |
| `method`                 | `string`    | Free-form, non-empty label of how data was collected (see note) |
| `metadataURI`            | `string`    | Optional IPFS/HTTPS link to supporting evidence                 |

> **Note:** The `toTimestamp` is derived on-chain: `fromTimestamp + readings.length * readingIntervalMinutes * 60`.
>
> **`method`** is only required to be non-empty (the resolver reverts with `InvalidMethod` on `""`); nothing else is validated. The values `"iot"`, `"manual"` and `"estimated"` are conventions, `attestZeroPeriod` defaults to `"0 report"` and any other label (for example `"downtime"`) is accepted. Do not branch on it in security-relevant logic.
>
> **Timestamps.** The contracts do not compare `fromTimestamp` with the current time (a period may end in the future) and impose no alignment (to the hour, day or any grid). The only rule is continuity per project: the first attestation of a project may start at any `fromTimestamp`; every later one must start exactly at the previous `toTimestamp` (`NonSequentialAttestation` otherwise), and `toTimestamp` must exceed `fromTimestamp` (`InvalidTimestamps`). The SDK adds a client-side check that `toTimestamp` fits `uint64`. No maximum number of readings per attestation is enforced by the SDK or the resolver: it is bounded only by the block gas limit, so estimate gas first (`estimateAttestGas`) and split very long periods into several attestations.
>
> Energy is always expressed in **watt-hours (Wh)** as `uint256` to avoid floating-point precision issues on-chain.

---

## Installation

```bash
npm install energy-attestation-sdk ethers
```

> **Requirements:** to _use_ the package: Node.js >= 18 (`engines`) and ethers.js `^6.17.0` (peer dependency). Both are unchanged since 1.2.0. To _develop_ this repository you need Node.js `^22.18 || ^24.11 || >=26` (the build tool, tsup 9, requires that range; the test runner, vitest 5, accepts `^22.12 || ^24 || >=26`); see [CONTRIBUTING.md](CONTRIBUTING.md).

<a id="compatibility"></a>

### Compatibility

**Which versions exist.** Registry v2 support starts with SDK **1.3.0**; 1.2.0 and older have none. Install it with `npm install energy-attestation-sdk@^1.3.0 ethers`. If npm answers that no matching version exists (`npm view energy-attestation-sdk version` still prints 1.2.0), 1.3.0 is not published yet: build a tarball from this repository's source instead, `npm ci && npm run build && npm pack` (building needs Node `^22.18 || ^24.11 || >=26`), then `npm install ./energy-attestation-sdk-1.3.0.tgz ethers` in your project. A direct git dependency (`npm install github:...`) is not a supported path: `dist/` is git-ignored and there is no `prepare` script, so nothing would build it on install. The [CHANGELOG](CHANGELOG.md) lists everything 1.3.0 changes relative to 1.2.0. The registry implementation behind the proxy is either **v1** (what Polygon, Celo and Amoy ran before the upgrade) or **v2** (the [core repository](https://github.com/Suno-Finance/energy-attestation-service), tag `registry-v2.0.0`; its [`docs/UPGRADE-v2.md`](https://github.com/Suno-Finance/energy-attestation-service/blob/registry-v2.0.0/docs/UPGRADE-v2.md) describes the upgrade). Which network has been upgraded is the registry owner's decision and is announced by the core team; the SDK cannot know it from its configuration, so use the runtime check below.

| SDK version     | Registry implementation behind the proxy | Status                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1.3.0**       | **v2**                                   | Full: every non-owner-only v2 function, every event and every error is exposed                                                                                                                                                                                                                                                                                                                                                   |
| 1.3.0           | v1                                       | Every write and on-chain read that exists in 1.2.0 works, except `transferProject`, which 1.3.0 removed (v2 has no such function; [workaround](#project-transfer)). The v2-only calls fail (table below). Behind a Nethermind-style node (see [Integrity monitor](#integrity-monitor)) `checkProjectIntegrity` with `sdk.read` throws instead of reporting `watcherSuspended: undefined`; the same page gives the exact handling |
| 1.2.0 and older | v2                                       | Reads, `attest`, `overwriteAttestation` keep working, but `transferProject` reverts (removed in v2), `transferWatcherOwnership` / `transferEnergyTypeAdmin` only **propose** (no accept helper), the new errors decode as `UnknownError`; and any copy of the old on-chain contract ABI that you hold still lists the `EnergyRevoked` event, which no registry version ever emitted                                              |

The registry **proxy address never changes** across the upgrade (Polygon and Celo `0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1`, Amoy `0x059D4655941204cf6aaC1cF578Aa9dc5D3ed6B39`); neither does the resolver or the schema UID. The SDK needs **no configuration change** for the upgrade: use SDK 1.3.0 once it is published (see above). The **subgraph** is a separate matter: see [Subgraph URLs](#subgraph-urls).

What happens on a **v1** proxy (before the owner runs `upgradeToAndCall`):

| SDK call                                                                                                                                                                               | Behavior on v1                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attest`, `overwriteAttestation`, `attestBatch`, `attestZeroPeriod`, every other write method                                                                                          | Unchanged (v1's `transferProject` is not in SDK 1.3.0: see [Two-step project transfer](#project-transfer))                                                                                                                                                                                                                                                                              |
| `sdk.read.isWatcherSuspended`, `getPendingWatcherOwner`, `getPendingEnergyTypeAdmin`, `getAttestationRecord`, `hasAttestationRecord`, `getProjectContext`, `getPendingProjectTransfer` | Throw (ethers `CALL_EXCEPTION`: the function does not exist; the node reports an empty revert, or on Nethermind-style nodes revert data `"revert"`, see below)                                                                                                                                                                                                                          |
| `acceptWatcherOwnership`, `acceptEnergyTypeAdmin`, `suspendWatcher`, `unsuspendWatcher`, `proposeProjectTransfer`, `acceptProjectTransfer`, `cancelProjectTransfer`                    | Revert without data (function missing); the SDK throws a `ContractRevertError` with `errorName: "UnknownError"` or a `TransactionError`; which one depends on the shape of the node's error, so do not branch on it. `isMissingFunctionRevert` does **not** accept either class (it only classifies a raw ethers `CALL_EXCEPTION`): probe with the read call `isWatcherSuspended` first |
| `transferWatcherOwnership`, `transferEnergyTypeAdmin`                                                                                                                                  | **One-step** transfer (the role moves immediately). On v2 the same call only proposes                                                                                                                                                                                                                                                                                                   |
| `EnergyQuery.checkProjectIntegrity`                                                                                                                                                    | Works; `report.watcherSuspended` is `undefined` (behind a Nethermind-style node, `sdk.read` makes it throw instead, see [Integrity monitor](#integrity-monitor) item 9)                                                                                                                                                                                                                 |
| `EnergyQuery.getWatcherSuspension`                                                                                                                                                     | Needs a subgraph deployment with v2 support, independent of the registry version                                                                                                                                                                                                                                                                                                        |

`"UnknownError"` is not a `ContractErrorCode` member: it is the `errorName` the SDK puts on a `ContractRevertError` whose revert data is in neither ABI (or is empty-selector data), with `source: "unknown"`.

**Detect the registry version at runtime.** `isWatcherSuspended` exists only on v2 and, on v2, never reverts (an unknown watcher id simply returns `false`), so probing id `1` is safe:

```typescript
import { isMissingFunctionRevert } from "energy-attestation-sdk";

async function registryIsV2(): Promise<boolean> {
  try {
    await sdk.read.isWatcherSuspended(1);
    return true;
  } catch (error) {
    if (isMissingFunctionRevert(error)) return false; // v1: the function does not exist
    throw error; // unknown: rate limit, timeout, pruned state... do NOT read this as v1
  }
}
```

On v1 the call throws a `CALL_EXCEPTION`, but ethers v6 raises the same code for every RPC failure, which is why the exported classifier `isMissingFunctionRevert(error)` exists. It returns `true` only when the node's own error text (`error.info.error.message`) contains "revert" (geth: "execution reverted") or the revert data is exactly `"0x"` (anvil, hardhat), and never for recognised pruned-state errors (limit: if a node paired a pruned-state message with data `0x`, ethers drops the node text and it would be read as v1; no major client is known to do this). Nethermind answers a missing function with "VM execution error." and data `"revert"`, which the classifier deliberately treats as unknown (it propagates). `checkProjectIntegrity` applies the same rule.

**Behind a Nethermind-style node `registryIsV2()` rethrows on v1, always.** The SDK offers no other version probe and does not know which of its built-in default RPCs run which client software (it knows neither that nor whether they serve historical state). Your options: use an RPC that answers like geth (own node or provider; test it once against a v1 registry), configure the registry version per network yourself, or inspect the implementation behind the proxy (the core repository's `scripts/registry-v2-snapshot.ts` reports whether the current implementation is the v1 baseline).

**Browser wallets (`BrowserProvider`, MetaMask, WalletConnect).** The classifier only looks at the error object ethers builds (`code === "CALL_EXCEPTION"`, then `data` or the node text in `info.error.message`); how a given wallet relays a call to a missing function was **not** tested and is not known here. If a wallet relays it with other text, `registryIsV2()` rethrows rather than reporting v1. The reverse is possible: if a wallet relays some other failure as a `CALL_EXCEPTION` whose text contains "revert" or whose `data` is `"0x"`, the classifier would take it for v1, so do not trust a wallet-relayed `false`. The robust way is to run the probe with a read-only reader on your own `JsonRpcProvider` (see the integrity monitor, item 1) and not through the wallet.

### Graph API key

`EnergyQuery` queries the Energy Attestation subgraphs hosted on [The Graph](https://thegraph.com). The hosted gateway requires a **free API key** from The Graph Studio (the constructor itself does not require one, see [Subgraph URLs](#subgraph-urls) for key-less setups behind your own proxy):

1. Go to [thegraph.com/studio](https://thegraph.com/studio) and sign in
2. Navigate to **API Keys** → **Create API key**
3. Pass it to `EnergyQuery` via the `apiKey` option

The subgraphs are deployed and maintained by the Energy Attestation Service: you only need your own key, not your own subgraph. Which deployment a URL points to, and which ones know about registry v2, is covered in [Subgraph URLs](#subgraph-urls).

---

## Quick Start

### Node.js / IoT / Scripts (private key)

```typescript
import { EnergySDK, Network, Interval, EnergyType } from "energy-attestation-sdk";

// --- Section 1: Watcher wallet (owner) registers watcher + project ---
//
// This wallet will OWN the watcher and project.
const watcherSdk = await EnergySDK.fromPrivateKey({
  privateKey: process.env.WATCHER_PRIVATE_KEY!,
  network: Network.AMOY,
});

// 1. Register a watcher (organization)
const { watcherId } = await watcherSdk.watchers.createWatcher("My Energy Company");

// 2. Register a solar generation project
const { projectId } = await watcherSdk.projects.createProject(
  watcherId,
  "Solar Farm Alpha",
  EnergyType.SOLAR_PV,
);

// --- Section 2: Separate attester wallet submits readings ---
//
// This wallet is DIFFERENT from the watcher owner wallet.
const attesterSdk = await EnergySDK.fromPrivateKey({
  privateKey: process.env.ATTESTER_PRIVATE_KEY!,
  network: Network.AMOY,
});

// 3. Watcher owner authorizes the attester wallet for this project
await watcherSdk.attesters.addAttester(projectId, attesterSdk.address);

// 4. Attester submits 4 hourly readings (Wh per hour)
const { uid, txHash } = await attesterSdk.attestations.attest({
  projectId: Number(projectId), // ids returned by the SDK are bigint; AttestParams.projectId is a number
  readings: [1500n, 1800n, 2100n, 1900n],
  readingIntervalMinutes: Interval.Hourly, // or a custom number in minutes
  fromTimestamp: 1700000000,
  method: "iot",
  metadataURI: "ipfs://Qm...",
});

console.log(`Attestation UID: ${uid}`);
console.log(`Transaction: ${txHash}`);
```

### Browser dApp (MetaMask, WalletConnect, etc.)

```typescript
import { EnergySDK, Network } from "energy-attestation-sdk";
import { BrowserProvider } from "ethers";

// Connect to the user's browser wallet (window.ethereum is typed by your wallet library,
// or declare it yourself: `declare global { interface Window { ethereum: Eip1193Provider } }`)
const browserProvider = new BrowserProvider(window.ethereum);
const signer = await browserProvider.getSigner();

const sdk = await EnergySDK.fromSigner({
  signer,
  network: Network.CELO,
});

// All SDK methods work identically — the signer handles transaction signing
const { watcherId } = await sdk.watchers.createWatcher("My Organization");
console.log(`Connected as: ${sdk.address}`);
```

---

## Usage Examples

### Sequential attestations (IoT device loop)

Attestations must form a **continuous chain** with no gaps. Use `getProjectLastTimestamp()` to determine where the next one starts:

```typescript
import { Interval } from "energy-attestation-sdk";

// Get the chain tip — next attestation must start here
const lastTimestamp = await sdk.read.getProjectLastTimestamp(projectId);
const fromTimestamp =
  lastTimestamp === 0n
    ? Math.floor(Date.now() / 1000) - 3600 // First attestation: start 1 hour ago
    : Number(lastTimestamp); // Continue the chain

await sdk.attestations.attest({
  projectId: 1,
  readings: [2500n],
  readingIntervalMinutes: Interval.Hourly,
  fromTimestamp,
  method: "iot",
});
```

### Recording a zero period (downtime, gap fill)

When a device is offline or data is unavailable, use `attestZeroPeriod` to keep the chain continuous. `fromTimestamp` is automatically fetched from the project's last attested timestamp — no manual bookkeeping needed.

> **Note:** You can also record zeros with the regular `attest()` method by passing `readings: [0n]` directly. `attestZeroPeriod` is just a convenience wrapper that handles the timestamp lookup and zero-filling for you.

```typescript
import { Interval } from "energy-attestation-sdk";

// Record a full day of zero output (e.g., device was offline)
const { uid } = await sdk.attestations.attestZeroPeriod({
  projectId: 1,
  interval: Interval.Daily, // covers exactly 1 day
  method: "downtime", // optional — defaults to "0 report"
  metadataURI: "ipfs://Qm...", // optional — link to incident report
});
```

The zero period is fully replaceable later with real readings at any granularity, as long as the replacement covers the same total time window:

```typescript
import { Interval } from "energy-attestation-sdk";

// Replace the daily zero with 24 hourly real readings (exactly 24, to cover the same day)
declare const hourlyReadings: bigint[];
const lastTimestamp = await sdk.read.getProjectLastTimestamp(1);

await sdk.attestations.overwriteAttestation({
  projectId: 1,
  readings: hourlyReadings,
  readingIntervalMinutes: Interval.Hourly,
  fromTimestamp: Number(lastTimestamp) - Interval.Daily * 60, // start of the zero period
  method: "iot",
  refUID: uid,
});
```

### Correcting a previous attestation

If readings were wrong, submit a **replacement**. This is a **two-transaction flow** handled automatically by the SDK — first the replacement attestation is submitted (the resolver's `onAttest` hook detects the non-zero `refUID`, validates the period is identical, and records the replacement atomically), then the old attestation is revoked on EAS so it appears as revoked on EAS explorer. The original attestation is marked as replaced on-chain; totals are updated in the same first transaction.

```typescript
import { Interval } from "energy-attestation-sdk";

const { uid: newUid, txHash } = await sdk.attestations.overwriteAttestation({
  projectId: 1,
  readings: [2800n], // Corrected readings
  readingIntervalMinutes: Interval.Hourly,
  fromTimestamp: 1700000000, // Must match original period exactly
  method: "manual",
  metadataURI: "ipfs://Qm...", // Link to correction justification
  refUID: "0xabc...def", // UID of the attestation being replaced
});
// `uid` and `txHash` are those of the FIRST transaction (the replacement attestation).
```

**Which of the two transactions failed?** `overwriteAttestation` throws the same error classes whichever one failed, with no field that names the stage, so decide from the chain, not from the error. What the error's `txHash` is: for a failure of the first transaction (replacement) it is the replacement's hash (if the SDK received one, for example when waiting for the receipt timed out); for a failure of the second (revoke) it is the revoke's hash, or `undefined` when the revoke never got one. It is **never** the replacement's hash on a revoke failure: each transaction has its own scope. Procedure:

1. `const replacement = await sdk.read.getReplacementUID(refUID)`.
2. **Zero**: the replacement is not recorded. Decide whether it can still arrive:
   - `error.txHash` is set: `provider.getTransactionReceipt(error.txHash)`. A receipt with `status` 0 means it reverted. `null` means it may still be pending: do **not** call `overwriteAttestation` again yet (a later duplicate would be rejected as already replaced once the first one is mined).
   - No `txHash`: the SDK never received a hash. Usually nothing was sent, but a lost `eth_sendRawTransaction` response can hide a broadcast.
   - To conclude that nothing is in flight, compare `await provider.getTransactionCount(sender, "pending")` with `await provider.getTransactionCount(sender, "latest")` (`sender` is the signer's address, `await signer.getAddress()`): equal means the sender has nothing pending **as seen by that node**; behind a load-balanced provider repeat after a short wait. With a hash you can also read the transaction's nonce via `provider.getTransaction(error.txHash)` (it returns `null` once a node dropped the transaction, or when a load-balanced node never saw it), but a nonce that moved past it only proves it was dropped, **or** that the transaction itself was mined after your receipt check, **or** that something else took the nonce (possibly a speed-up or rebroadcast of this very replacement).
   - **Always** re-read `getReplacementUID(refUID)` (and the receipt) after that check, and only if it is still zero fix the cause and call `overwriteAttestation` again.
3. **Non-zero**: the replacement is final, the failure was (or must be treated as) the revoke: continue below. Do **not** use `error.txHash` to judge the revoke in this branch: it may be the replacement's hash (for example when waiting for the first receipt timed out but the transaction was mined later), and both transactions go to EAS, so that receipt succeeding says nothing about the revoke. Use the EAS `revocationTime` check in step 3 below.

**What if the second transaction fails?** The two transactions are independent. Once the first one is mined the replacement is final on-chain: the registry has recorded it and moved every total. If the second one (the EAS `revoke` of the old UID) then fails (rejected, out of gas, RPC error), `overwriteAttestation` throws the decoded error (`ContractRevertError` or `TransactionError`) and **does not return the new UID** (nor the first transaction's hash: the error's `txHash`, if any, belongs to the revoke or is absent), even though the replacement exists. Recovery, in this order:

1. Do **not** call `overwriteAttestation` again: it throws `ConfigurationError` ("already replaced"), because the registry now knows the replacement.
2. Read the new UID: `await sdk.read.getReplacementUID(refUID)` (non-zero once the replacement is recorded); `sdk.read.getAttestedPeriodUID(projectId, fromTimestamp, toTimestamp)` returns the attestation now covering the period.
3. Check the old attestation on EAS first: if the revoke transaction was actually sent and only waiting for it failed (timeout, dropped connection), it may already be mined, and a second revoke would revert (`AlreadyRevoked`). The SDK has no wrapper for it: call `getAttestation(refUID)` on the EAS contract (address `getNetworkConfig(network).eas`, which is the built-in address: if you built the SDK with an `easAddress` override, use that one instead) or open the attestation in an EAS explorer, and look at its `revocationTime` (`0` while not revoked). The retry's failure would surface as a `ContractRevertError` with `errorName: "UnknownError"`, because `AlreadyRevoked` is an EAS error, not in the SDK's ABIs.
4. If it is not revoked, retry only the revoke: `await sdk.attestations.revokeAttestation(refUID)`. This is allowed because the old attestation is now replaced (see below).

**Who may replace, and who may revoke.** The resolver accepts a replacement from **any wallet authorised for the project** (project-level or watcher-level attester); it does not require the original attester. EAS itself, however, only lets the **original attester** revoke an attestation. So when a different wallet (for example an auditor correcting a device's attestation) calls `overwriteAttestation`, the first transaction succeeds and the second reverts with EAS's `AccessDenied()` error, which has the same selector as the `AccessDenied` in the resolver ABI, so it surfaces as `ContractRevertError` with `errorName: "AccessDenied"` and `source: "resolver"` (the `source` is only the first ABI that matched, not proof of which contract reverted; match on `errorName`, or better, decide from `getReplacementUID(refUID)`), and step 4 would fail the same way for that wallet. Nothing needs to be done: the replacement already stands and every registry total and query follows it; the old attestation simply stays un-revoked on the EAS explorer (the original attester's wallet could still run `revokeAttestation(refUID)` for cosmetics). Treat that revoke failure as expected in this setup and do not retry the replacement.

The data is correct throughout; the only loss is cosmetic (the old attestation is not yet shown as revoked on the EAS explorer). `estimateOverwriteAttestationGas` returns one `bigint`: the sum of the gas of both transactions (the revoke estimate falls back to 50000 when it cannot be simulated, which is the case before the first transaction is mined).

> **Important:** The replacement must cover the **exact same time period** (same `fromTimestamp` and derived `toTimestamp`). The readings, their interval (`readingIntervalMinutes`, as long as the total duration is the same, for example 24 hourly readings for a daily one), the method and the metadata can change.

The SDK pre-validates the project, the period match and the "already replaced" state by fetching the original attestation before sending the transaction, surfacing mismatches as a `ConfigurationError` without spending gas. The resolver enforces the same rules on-chain as a final guarantee.

### Querying project state

All read methods are **gas-free** view calls:

```typescript
// Project info
const project = await sdk.read.getProject(projectId);
console.log(`${project.name} — type: ${project.energyType}, registered: ${project.registered}`);

// Energy totals (in Wh)
const generated = await sdk.read.getTotalGeneratedEnergy(projectId);
console.log(`Total generated: ${generated} Wh (${generated / 1000n} kWh)`);

// Watcher-level aggregates
const watcherTotal = await sdk.read.getTotalGeneratedEnergyByWatcher(watcherId);

// Check if an address is authorized to submit readings
const canAttest = await sdk.read.isProjectAttester(projectId, "0x...");
```

### Querying indexed data (EnergyQuery)

`EnergyQuery` is a standalone class — no private key needed — for querying the indexed subgraph. It enables listing, filtering, pagination, and time-series queries that aren't possible with on-chain calls alone:

```typescript
import { EnergyQuery, Network } from "energy-attestation-sdk";

const query = new EnergyQuery({
  network: Network.AMOY,
  apiKey: process.env.GRAPH_API_KEY,
});

// Global protocol stats (null if the subgraph has no Protocol entity yet)
const protocol = await query.getProtocol();
if (protocol) {
  console.log(`Total projects: ${protocol.totalProjects}`);
  console.log(`Total generated: ${protocol.totalGeneratedWh} Wh`);
}

// List all registered watchers
const watchers = await query.getWatchers({ registered: true });

// Get a single watcher with its projects, attesters, and ownership history
const watcher = await query.getWatcher("1");

// List projects for a watcher, ordered by total generation
const projects = await query.getProjects({
  watcherId: "1",
  orderBy: "totalGeneratedWh",
  orderDirection: "desc",
});

// All active attestations for a project within a time range (a page: items + hasMore)
const attestations = await query.getAttestations({
  projectId: "42",
  replaced: false,
  fromTimestamp_gte: "1700000000",
  fromTimestamp_lte: "1710000000",
});

// Daily energy snapshots for charting (an array, no hasMore: at most `first` rows, default 365;
// for a longer window use query.iterateDailySnapshots, see "Paging limits")
const snapshots = await query.getDailySnapshots({
  projectId: "42",
  dateFrom: "2025-01-01",
  dateTo: "2025-01-31",
});
// => [{ id: "42-2025-01-01", date: "2025-01-01", timestamp: "1735689600", generatedWh: "1250000",
//       consumedWh: "0", attestationCount: 24, project: { id: "42", name: "..." } }, ...]
// (an array, one row per UTC day of that project; BigInt fields are strings, counters are numbers)

// List all authorized attesters for a project
const attesters = await query.getProjectAttesters("42", { active: true });
```

> **Note:** `EnergyQuery` needs a subgraph URL. Amoy, Polygon and Celo all have a built-in default URL, but those defaults are the existing deployments, which **predate the registry v2 schema**; for anything v2-specific (suspension) pass an explicit `subgraphUrl`. The full, exact story and a how-to-find-the-URL recipe are in [Subgraph URLs](#subgraph-urls). Field shapes of every returned entity are in [Subgraph entity shapes](#subgraph-entity-shapes).

#### Replaced attestations: do not double count

A replacement attestation supersedes the one it `replaces`, but **both stay in the subgraph**. The old one is flagged `replaced: true`. A plain `getAttestations()` returns both, so summing its `energyWh` counts the replaced period twice. Use `getActiveAttestations()` / `iterateActiveAttestations()` (they force `replaced: false`), or `filterActiveAttestations(list)` on a list you already have.

```typescript
const { items } = await query.getActiveAttestations({ projectId: "42" });
for await (const a of query.iterateActiveAttestations({ projectId: "42" })) {
  // only attestations that are still in force
}
```

#### Daily snapshots are UTC days; local days from readings

`getDailySnapshots` buckets energy by **UTC calendar day** (`date` is the UTC day that contains the start of each reading). A project in Colombia (UTC-5) has its local day split across two snapshots. For local calendar days, aggregate the attestation `readings` instead: reading `i` of an attestation with `n` readings starts at `fromTimestamp + i * (toTimestamp - fromTimestamp) / n` and is assigned, whole, to the local day that contains its start.

```typescript
// Convenience: fetches the active attestations of a project and aggregates them
const { days, totalWh, unresolved } = await query.getDailyEnergy("42", {
  timeZone: "America/Bogota",
  dateFrom: "2025-01-01",
  dateTo: "2025-01-31",
});
// days => [{ date: "2025-01-01", wh: 1250000n }, ...]  (wh is a bigint)

// Or on attestations you already hold (an ARRAY of attestations; the helper skips replaced ones by
// default). Collect ALL of them: a single getAttestations page holds at most `first` (100) rows.
import { aggregateReadingsByDay } from "energy-attestation-sdk";
const all = [];
for await (const a of query.iterateActiveAttestations({ projectId: "42" })) all.push(a);
const result = aggregateReadingsByDay(all, { timeZone: "America/Bogota" });
```

`getDailyEnergy(projectId, options)` details, all from the implementation:

- **One project per call.** `options` is optional. Options: `timeZone` (default `"UTC"`), `dateFrom`, `dateTo` (`YYYY-MM-DD`; omitting both returns the project's full history, giving only one leaves the other side open), `dayAssignment` (default `"start"`). There is no `includeReplaced` here: it always uses active attestations only (`aggregateReadingsByDay` has `includeReplaced`, default `false`).
- **Window.** `dateFrom` and `dateTo` are **inclusive local dates in `timeZone`**. Only attestations overlapping the window (plus a one-day margin for zone edges) are downloaded; `days` is then cut to `dateFrom <= date <= dateTo`, and `totalWh` is recomputed from the kept days.
- **Result.** `days` is sorted ascending by `date`; a day appears only if at least one reading starts on it (a zero reading counts, so it appears with `wh: 0n`); days with no readings are **not** filled in. `totalWh` and every `wh` are `bigint`. `unresolved` is as described below.
- **Several projects (for example every project of one watcher).** `aggregateReadingsByDay` **sums every attestation you give it**, regardless of project **and of direction**, so a list that mixes generator and consumer projects would add consumption to generation. Split by direction first (`energyType` is `null` on a consumer attestation) and aggregate each side in one call:

```typescript
import { aggregateReadingsByDay } from "energy-attestation-sdk";

const projectIds: string[] = [];
for await (const p of query.iterateProjects({ watcherId: "1" })) projectIds.push(p.id);
const attestations = [];
for await (const a of query.iterateActiveAttestations({ projectIds })) {
  attestations.push(a);
}
const generation = aggregateReadingsByDay(
  attestations.filter((a) => a.energyType !== null),
  { timeZone: "America/Bogota" },
);
const consumption = aggregateReadingsByDay(
  attestations.filter((a) => a.energyType === null),
  { timeZone: "America/Bogota" },
);
console.log(generation.totalWh, consumption.totalWh, generation.unresolved.length);
```

A monthly figure is the sum of the `wh` of the days of that month (there is no monthly helper): `days.filter((d) => d.date.startsWith("2025-01")).reduce((sum, d) => sum + d.wh, 0n)`.

**Which day a reading belongs to (exact rule).** Reading `i` of an attestation with `n` readings starts at `fromTimestamp + i * (toTimestamp - fromTimestamp) / n` (integer division). The whole reading is assigned to the calendar day, **in the requested `timeZone`**, that contains its **start**; a reading is never split across days. The default time zone is `"UTC"`, which matches `getDailySnapshots` when each attestation's span divides evenly by its reading count (always the case for attestations the resolver produces; for an uneven span the subgraph starts reading `i` at `from + i * floor(span / n)` and this SDK at `from + floor(i * span / n)`, which can place a reading on a different day). In that case, for attestations whose readings are consistent, summing the snapshot rows of the active attestations gives the same days and values. They differ for attestations without (or with inconsistent) readings: the subgraph spreads their energy proportionally over the UTC days of the period, whereas `getDailyEnergy` / `aggregateReadingsByDay` never spread and list them in `unresolved`. Consequences:

- West of UTC, a reading that starts at 00:00 UTC belongs to the **previous** local day. Three daily readings (10, 20, 30 Wh) starting 2024-01-02T00:00Z give `America/Bogota` (UTC-5) `2024-01-01=10, 2024-01-02=20, 2024-01-03=30`, and `UTC` or `Europe/Madrid` (UTC+1 in January) `2024-01-02=10, 2024-01-03=20, 2024-01-04=30`.
- Days come from the zone's own calendar, so DST is followed and a local day can have 23 or 25 hours. 48 hourly readings of 1 Wh starting 2024-03-30T22:00Z in `Europe/Madrid` give `2024-03-30=1, 2024-03-31=23, 2024-04-01=24` (Madrid skipped an hour on 2024-03-31).
- Optional `dayAssignment: "midpoint"` (on `aggregateReadingsByDay` and `getDailyEnergy`, default `"start"`) assigns reading `i` of `n` to the day containing `from + floor((2i+1)*(to-from)/(2n))` (integer seconds) instead of its start. With it the Bogota example above becomes `2024-01-02=10, 2024-01-03=20, 2024-01-04=30`. When the span does not divide evenly the floors matter: with `to-from = 3` s and `n = 4`, start offsets are `0,0,1,2` and midpoint offsets are `0,1,1,2`. It only changes which day a whole reading lands on, never splits it, and does **not** reconcile with `getDailySnapshots` (which always uses the start); keep the default when you compare against snapshots.

**Input and result types of `aggregateReadingsByDay` (and of `evaluateProjectIntegrity`).** All are exported from the package root. Each declaration below is asserted identical to the exported type by `npm run check:docs`. Values are **strings, exactly as the subgraph returns them** (not `bigint` or `number`: convert with `String(...)` if you hold bigints from your own database or from events). `ReadingsAttestation` is what `evaluateProjectIntegrity({ activeAttestations })` takes (all fields required except `replaced`); `AggregateReadingsInput` is what `aggregateReadingsByDay` takes, which also accepts an attestation without `energyWh` (reported as unknown, never as 0). `replaced` is optional: a missing value means "not replaced".

```typescript
import type { SubgraphEnergyAttestation } from "energy-attestation-sdk";

type ReadingsAttestation = Pick<
  SubgraphEnergyAttestation,
  "id" | "fromTimestamp" | "toTimestamp" | "energyWh" | "readings"
> &
  Partial<Pick<SubgraphEnergyAttestation, "replaced">>;

type AggregateReadingsInput = Omit<ReadingsAttestation, "energyWh"> & {
  energyWh?: string | null;
};

interface DailyEnergy {
  date: string; // YYYY-MM-DD in the requested time zone
  wh: bigint;
}

type UnresolvedReason = "empty_readings" | "invalid_period";

interface UnresolvedAttestation {
  id: string;
  energyWh: string | null; // echoed as given; null = unknown (not zero)
  reason: UnresolvedReason;
  fromTimestamp: string; //   Unix seconds
  toTimestamp: string; //     Unix seconds, exclusive
}

interface AggregateReadingsResult {
  days: DailyEnergy[]; //                 ascending; days without readings are not included
  totalWh: bigint; //                     sum of days[].wh
  unresolved: UnresolvedAttestation[]; // NOT part of days / totalWh
}
```

`unresolved[].reason` has exactly two values: `"empty_readings"` (the attestation has no readings in the data you gave, so it cannot be split into days; also what a replacement looks like on a subgraph that did not index its readings) and `"invalid_period"` (`toTimestamp <= fromTimestamp`, so the reading start times are undefined).

`unresolved` entries are `{ id, energyWh, reason, fromTimestamp, toTimestamp }` (periods as Unix-second strings, always set), so a consumer can spread an attestation's `energyWh` itself. `energyWh` is `null` when the input attestation had none: **unknown, not zero**. An attestation with no readings and no `energyWh` is therefore listed as `empty_readings` with `energyWh: null`; one with a known `energyWh` of `0` is not listed. `energyWh` is read only for attestations that end up in `unresolved` and is echoed exactly as given; a malformed value (including `""`, whitespace-only and negative values) throws `ConfigurationError` there, while valid readings aggregate regardless of `energyWh`. A malformed reading throws `ConfigurationError` whenever the attestation's readings are processed; for a zero or negative span the readings are never parsed and the attestation is reported as `invalid_period` instead. `getDailyEnergy` rejects an unknown `timeZone` or `dayAssignment` before downloading anything.

Attestations that carry energy but have no `readings` in the subgraph cannot be split into days. They are returned in `unresolved` (never spread uniformly), and their energy is not in `days`/`totalWh`. Replaced attestations are skipped unless `includeReplaced: true`.

<a id="integrity-monitor"></a>

#### Checking the subgraph against the chain (integrity monitor)

`checkProjectIntegrity(chain, projectId)` compares a project's subgraph data with the on-chain registry accumulators and returns a report instead of throwing on a mismatch. It checks the subgraph project total, the sum of the active attestations' `energyWh`, the sum of their `readings` and `lastToTimestamp` against the registry, and flags any attestation whose `readings` are empty (while it has energy) or do not add up to its `energyWh`.

**1. Getting a reader without a key.** `chain` is anything that implements `OnChainTotalsReader` (below); `sdk.read` does. `EnergySDK` can only be built from a private key or a signer, but a signer does not need a key: an ethers `VoidSigner` (an address plus a provider, no signing ability) is enough for every read, and any write on it fails. The provider decides which RPC the pinned reads use: pass your own, archive-capable endpoint.

```typescript
import { JsonRpcProvider, VoidSigner, ZeroAddress } from "ethers";
import { EnergyQuery, EnergySDK, Network, integrityAlerts } from "energy-attestation-sdk";

const provider = new JsonRpcProvider(process.env["RPC_URL"]); // your own archive node, see "Pinned reads" below
const reader = await EnergySDK.fromSigner({
  signer: new VoidSigner(ZeroAddress, provider),
  network: Network.POLYGON, // fromSigner checks that the provider is on this chain
});
const monitor = new EnergyQuery({
  network: Network.POLYGON,
  subgraphUrl: process.env["SUBGRAPH_URL"], // see "Subgraph URLs"
  apiKey: process.env["GRAPH_API_KEY"],
});

const report = await monitor.checkProjectIntegrity(reader.read, "42"); // projectId is a string here
for (const issue of integrityAlerts(report)) {
  console.error(issue.code, issue.message, issue.attestationId, issue.subgraph, issue.onChain);
}
```

**2. Imports.** Everything is exported from the package root: values `integrityAlerts`, `evaluateProjectIntegrity`, `isMissingFunctionRevert`, `isSubgraphMissingSuspensionFields`; types `OnChainTotalsReader`, `ProjectIntegrityReport`, `IntegrityIssue`, `IntegrityIssueCode`, `ProjectIntegrityInput`, `ReadingsAttestation`.

**3. The reader interface** (`blockTag` pins a read to a block; the optional last method is what makes the check suspension-aware):

```typescript
interface OnChainTotalsReader {
  getTotalGeneratedEnergy(
    projectId: number | bigint,
    blockTag?: number | bigint | string,
  ): Promise<bigint>;
  getTotalConsumedEnergy(
    projectId: number | bigint,
    blockTag?: number | bigint | string,
  ): Promise<bigint>;
  getProjectLastTimestamp(
    projectId: number | bigint,
    blockTag?: number | bigint | string,
  ): Promise<bigint>;
  isWatcherSuspended?(
    watcherId: number | bigint,
    blockTag?: number | bigint | string,
  ): Promise<boolean>;
}
```

**4. The report.** `subgraphBlock` is a JS `number` (the block both sides were read at; `undefined` when the reads ended up un-pinned). `totals` are `bigint`s; the issue values (`subgraph`, `onChain`) are decimal strings.

```typescript
type IntegrityIssueCode =
  | "PROJECT_NOT_FOUND"
  | "SUBGRAPH_TOTAL_MISMATCH"
  | "ACTIVE_ATTESTATIONS_TOTAL_MISMATCH"
  | "READINGS_TOTAL_MISMATCH"
  | "ATTESTATION_READINGS_SUM_MISMATCH"
  | "ATTESTATION_READINGS_EMPTY"
  | "LAST_TIMESTAMP_MISMATCH"
  | "SUBGRAPH_INDEXING_ERRORS"
  | "PINNED_READ_UNAVAILABLE" // informational
  | "WATCHER_SUSPENDED"; // informational

interface IntegrityIssue {
  code: IntegrityIssueCode;
  message: string;
  attestationId?: string; // set when the issue concerns one attestation
  subgraph?: string; //      value found in the subgraph (decimal string)
  onChain?: string; //       value found on-chain (decimal string); see the note below for two codes
}

interface ProjectIntegrityReport {
  projectId: string;
  ok: boolean;
  kind: "generator" | "consumer";
  totals: {
    onChainWh: bigint;
    subgraphProjectWh: bigint;
    activeAttestationsWh: bigint;
    activeReadingsWh: bigint;
  };
  activeAttestationCount: number;
  issues: IntegrityIssue[];
  subgraphBlock?: number;
  hasIndexingErrors?: boolean;
  inconclusive?: boolean;
  watcherSuspended?: boolean;
}
```

`ok` is `true` when there is no issue other than the two informational ones. For the four total/timestamp mismatch codes `subgraph` and `onChain` are the two compared values. For the per-attestation codes `ATTESTATION_READINGS_EMPTY` and `ATTESTATION_READINGS_SUM_MISMATCH` **no chain read is involved**: `onChain` holds that subgraph attestation's own `energyWh` and `subgraph` holds what its `readings` add up to (`"0"` when they are empty). The `PINNED_READ_UNAVAILABLE` message is `reads pinned to a common block were unavailable (<label>); value mismatches could not be verified at one block and may be a race`, where `<label>` is a **fixed label chosen by the SDK** (for example `missing trie node`), never text taken from the failed request, because that text can embed an RPC URL or key.

**5. Suspension (registry v2).** When the reader exposes `isWatcherSuspended` (`sdk.read` does), the project's watcher flag is read at the same pinned block and returned as `report.watcherSuspended` (`true` / `false`; `undefined` on a v1 registry, on a reader without the method, or when the project was not found). A suspended watcher adds an informational `WATCHER_SUSPENDED` issue: it does **not** make `ok` false (suspension never alters history, so subgraph and chain must still agree) and `integrityAlerts` omits it; read `report.watcherSuspended` to alert on it separately. Totals are still compared in full, because replacements are allowed while suspended. The flag is read at the pinned block: if that block is from before the registry's upgrade to v2, the function did not exist there, so by the classifier rules `watcherSuspended` comes back `undefined` (or the call rethrows behind a Nethermind-style node); this follows from the rules above and was not run against a live chain, so a monitor should not alert on `undefined` alone.

**6. Alert rule.** Use `integrityAlerts(report)`. It always returns `PROJECT_NOT_FOUND`, `SUBGRAPH_INDEXING_ERRORS` and the per-attestation readings issues, returns the four subgraph-vs-chain value mismatches (`SUBGRAPH_TOTAL_MISMATCH`, `ACTIVE_ATTESTATIONS_TOTAL_MISMATCH`, `READINGS_TOTAL_MISMATCH`, `LAST_TIMESTAMP_MISMATCH`) only when `!report.inconclusive`, and never the informational `PINNED_READ_UNAVAILABLE` and `WATCHER_SUSPENDED`. Also alert when `inconclusive` persists: the code does not fix a number, because it depends on your cadence; a reasonable starting point is 3 consecutive runs for a nightly job (persistent inconclusive means your RPC or the indexer cannot serve the pinned block).

**7. Pinned reads and which RPC.** The check reads the subgraph's `_meta` block `N`, queries the subgraph pinned to `N` and reads the registry at block `N` (so a lagging indexer does not cause false mismatches). That needs **historical (archive) state** on the RPC. The built-in default RPCs are public endpoints (`polygon-bor-rpc.publicnode.com`, `polygon-amoy-bor-rpc.publicnode.com`, `forno.celo.org`); the SDK does not know, and does not promise, whether they serve historical state or which client software they run. A monitor should pass its own archive-capable provider (as above). If the pinned reads fail it retries once at `N - 10`, then compares un-pinned and returns `inconclusive: true` plus the informational `PINNED_READ_UNAVAILABLE` issue instead of throwing. This applies **only** to recognised pin-unavailable errors: `missing trie node`, `header not found`, `unknown block`, `block N not found` (also `#N`, `0xHASH`, `number N`, `with number/hash X`, optionally `is`/`was`), `does not have access to archive state`, `no state available for block`, `historical state ... is not available / not available / unavailable / pruned`, `state at block X (is|has been) pruned|not available`, `block N (is|has been) pruned`; from the subgraph: `has only indexed up to block`, `data for block number N is therefore not yet available`, `indexer (is|fell|is running) behind` (not followed by `on ...`).

**8. Errors that are rethrown (not reports).** Everything else rejects the promise: on the subgraph side a plain `Error` (not an `EnergySDKError`; see [Errors from `EnergyQuery`](#errors-from-energyquery)) such as `Subgraph request failed ... [ETIMEDOUT]`, `Subgraph HTTP 429 error ...` or `Subgraph query error (...)`; on the chain side the raw ethers error (for example `CALL_EXCEPTION`, `TIMEOUT`, `SERVER_ERROR`). There is no built-in retry for queries: catch, wait and re-run.

**9. A v1 registry behind a Nethermind-style node.** On a v1 registry `isWatcherSuspended` does not exist. Geth, anvil and hardhat answer with an empty revert, which the SDK recognises as "v1" (so `watcherSuspended` is `undefined`). A Nethermind-style node answers "VM execution error." with revert data `"revert"`; the SDK deliberately treats that as unknown and **rethrows**, so `checkProjectIntegrity(sdk.read, ...)` rejects with the raw ethers `CALL_EXCEPTION` (`error.code === "CALL_EXCEPTION"`, `error.info.error.message === "VM execution error."`), not with an `EnergySDKError`. The supported handling is to pass a reader **without** `isWatcherSuspended`, which leaves `report.watcherSuspended` `undefined`:

```typescript
import type { OnChainTotalsReader } from "energy-attestation-sdk";

const withoutSuspension: OnChainTotalsReader = {
  getTotalGeneratedEnergy: (id, tag) => reader.read.getTotalGeneratedEnergy(id, tag),
  getTotalConsumedEnergy: (id, tag) => reader.read.getTotalConsumedEnergy(id, tag),
  getProjectLastTimestamp: (id, tag) => reader.read.getProjectLastTimestamp(id, tag),
};
const v1Report = await monitor.checkProjectIntegrity(withoutSuspension, "42");
```

On a registry that has been upgraded to v2 pass `reader.read` itself (see [Compatibility](#compatibility) for `registryIsV2()` to pick automatically; behind a Nethermind-style node that helper rethrows on v1, so there configure the reader per network as described there).

**10. Pure variant.** `evaluateProjectIntegrity({ project, activeAttestations, onChain })` does the same comparison on data you already fetched and never throws on a mismatch. Its input:

```typescript
import type { ReadingsAttestation } from "energy-attestation-sdk";

interface ProjectIntegrityInput {
  project: {
    id: string;
    totalGeneratedWh: string;
    totalConsumedWh: string;
    lastToTimestamp: string;
    energyType: { id: string } | null; // null = consumer project
  };
  activeAttestations: ReadingsAttestation[]; // replaced: false only
  onChain: { totalGenerated: bigint; totalConsumed: bigint; lastTimestamp: bigint };
  subgraphBlock?: number;
  hasIndexingErrors?: boolean;
  inconclusive?: boolean;
  inconclusiveReason?: string; // a fixed label; shown in PINNED_READ_UNAVAILABLE
  watcherSuspended?: boolean;
  watcherId?: string; // only used in the WATCHER_SUSPENDED message
}
```

**11. Many projects.** `iterateProjects` pages with `skip`, which The Graph caps at 5000. A monitor that must cover more than 5000 projects does not need the subgraph to enumerate them: project ids on the registry are `1 .. getNextProjectId() - 1`, so loop over that range and call `checkProjectIntegrity(reader.read, String(id))` for each.

> `iterateActiveAttestations` pages with a keyset cursor (not `skip`), so it is not subject to The Graph's 5000 `skip` cap and is safe against replacements landing mid-scan. Without `projectId` it walks the projects (`projectIds` order, else project `id` order, which is **string** order: "10" comes before "2") and pages each one: results are chronological only within a project. With a custom `orderBy`/`orderDirection` it falls back to `skip` paging, which is not safe against mid-scan replacements. The other `iterate*` helpers (`iterateWatchers`, `iterateProjects`, `iterateAttestations`, `iterateDailySnapshots`) page with `skip`.

---

### Managing attesters

Watcher owners control who can submit readings. Authorization works at two levels:

```typescript
// --- Per-project authorization ---

// Authorize specific devices/wallets for a single project
await sdk.attesters.addAttester(projectId, "0xIoTDevice1...");
await sdk.attesters.addAttester(projectId, "0xAuditor...");

// Batch operations (single transaction)
await sdk.attesters.addAttesters(projectId, ["0xDevice1...", "0xDevice2...", "0xDevice3..."]);

// --- Watcher-wide authorization ---

// Authorize a wallet across ALL projects under a watcher
await sdk.attesters.addWatcherAttester(watcherId, "0xCompanyBackend...");

// --- Revoke access ---

await sdk.attesters.removeAttester(projectId, "0xOldDevice...");
```

### Registry v2: two-step ownership, suspension, attestation records

Requires a registry on v2 (see [Compatibility](#compatibility)). All snippets use only the public API.

**Two-step watcher ownership.** `transferWatcherOwnership` only _proposes_; the new owner must accept from its own signer. Until then the current owner keeps control.

```typescript
// 1. Current owner proposes (the zero address is a well-formed address, so the SDK sends it and the
//    registry rejects it with ZeroAddress; a new proposal overwrites the pending one)
await currentOwnerSdk.watchers.transferWatcherOwnership(watcherId, newOwnerAddress);
console.log(await currentOwnerSdk.read.getPendingWatcherOwner(watcherId)); // newOwnerAddress

// 2. The proposed address accepts, using an SDK instance whose signer is newOwnerAddress
await newOwnerSdk.watchers.acceptWatcherOwnership(watcherId);
console.log((await newOwnerSdk.read.getWatcher(watcherId)).owner); // newOwnerAddress
console.log(await newOwnerSdk.read.getPendingWatcherOwner(watcherId)); // 0x000...000 (cleared)
```

**Cancelling a proposal.** The registry has no cancel function. Propose again to an address that will not accept (typically the current owner's own address): the pending slot is overwritten, so the previously proposed address can no longer accept.

The energy type admin role works the same way: `energyTypes.transferEnergyTypeAdmin(newAdmin)` proposes, `newAdminSdk.energyTypes.acceptEnergyTypeAdmin()` accepts, `read.getPendingEnergyTypeAdmin()` shows the proposal. With a Safe as the new owner, the Safe must execute the accept call itself (for example from the Safe Transaction Builder with the `acceptWatcherOwnership(uint64)` calldata); the SDK needs an ethers signer, so use it from an EOA-owned watcher or encode the call with `ENERGY_REGISTRY_ABI`.

**Safe / multisig calldata.** The SDK signs with an ethers signer. When the registry owner or the new watcher owner is a Safe, encode the call and send it from the Safe to the registry proxy (Transaction Builder, `value` 0):

```typescript
import { Interface } from "ethers";
import { ENERGY_REGISTRY_ABI } from "energy-attestation-sdk";

const registry = new Interface(ENERGY_REGISTRY_ABI);
registry.encodeFunctionData("acceptWatcherOwnership", [watcherId]);
registry.encodeFunctionData("acceptEnergyTypeAdmin", []);
registry.encodeFunctionData("suspendWatcher", [watcherId, "reason"]);
registry.encodeFunctionData("unsuspendWatcher", [watcherId]);
registry.encodeFunctionData("acceptProjectTransfer", [projectId, expectedToWatcherId]);
```

<a id="project-transfer"></a>

**Two-step project transfer.** v2 removed v1's one-step `transferProject`: the target watcher must consent. The owner of the project's current (source) watcher proposes, the owner of the target watcher accepts, and nothing moves until the accept.

```typescript
// 1. Source watcher owner proposes (a new proposal overwrites the pending one)
await sourceOwnerSdk.projects.proposeProjectTransfer(projectId, targetWatcherId);
const pending = await sourceOwnerSdk.read.getPendingProjectTransfer(projectId);
console.log(pending); // { toWatcherId: targetWatcherId, fromWatcherId, proposer }

// 2. Target watcher owner reviews the proposal and accepts, naming the target it reviewed
await targetOwnerSdk.projects.acceptProjectTransfer(projectId, pending.toWatcherId);

// 3. Right after accepting, review the project's per-project attesters (see below)
console.log(await targetOwnerSdk.read.isProjectAttester(projectId, "0xDevice..."));

// Instead of 2: the source owner withdraws the proposal
// await sourceOwnerSdk.projects.cancelProjectTransfer(projectId);
```

- `getPendingProjectTransfer(projectId)` returns `{ toWatcherId, fromWatcherId, proposer }` (`0n`, `0n`, zero address when nothing is pending). The subgraph equivalent is `EnergyQuery.getPendingProjectTransfer(projectId)` (fields `Project.pendingTransferTo` / `pendingTransferProposer`, plus a computed `stale` flag that only compares the proposer with the source watcher's owner: a pending proposal on a deregistered project is not `stale`, yet its accept reverts with `ProjectNotRegistered`, so check `getProject(id).registered` too); it needs a subgraph deployment built for the two-step transfer, older ones throw `SubgraphSuspensionFieldsMissingError` with a "predates the registry v2 project-transfer fields" message.
- `acceptProjectTransfer(projectId, expectedToWatcherId)` reverts with `ProposalTargetMismatch(projectId, expectedToWatcherId, pendingToWatcherId)` when the pending proposal now names another target (the source owner proposed again after you looked), so you only ever accept the proposal you reviewed.
- **Review the attesters after accepting.** The project brings its totals, history and its per-project attesters. The proposal does not fix the attester list: the source owner can still add per-project attesters between the proposal and your accept, and they can attest under your watcher until you remove them (`sdk.attesters.removeAttester`). Check them right after accepting (`sdk.read.isProjectAttester`, `EnergyQuery.getProjectAttesters`, or the `AttesterAdded` events). Watcher-wide attesters of the old watcher do not carry over.
- A proposal is bound to its source watcher and proposer: the accept reverts with `StaleProjectTransfer(projectId)` once the project is no longer under that watcher or that watcher's owner is no longer the proposer (for example after a watcher ownership change). The current source owner then cancels or proposes again.
- Errors, in the order the registry checks them. Propose: `ProjectNotRegistered` (unknown or deregistered), `UnauthorizedWatcherOwner`, `WatcherNotRegistered` (target), `WatcherIsSuspended` (source, then target). Accept: `ProjectNotRegistered`, `NoPendingProjectTransfer`, `ProposalTargetMismatch`, `UnauthorizedWatcherOwner` (caller is not the target owner), `StaleProjectTransfer`, `WatcherIsSuspended` (source, then target). Cancel: `NoPendingProjectTransfer` (also for an unknown project), `UnauthorizedWatcherOwner`. Cancel is allowed while either watcher is suspended and on a deregistered project.
- Events: `ProjectTransferProposed(projectId, fromWatcherId, toWatcherId, proposer)`, `ProjectTransferCancelled(projectId, fromWatcherId, toWatcherId)`, and on accept the v1 event `ProjectTransferred(projectId, fromWatcherId, toWatcherId)`.
- The accept scans the source watcher's project list, so its gas grows with that list: estimate it first (`estimateAcceptProjectTransferGas`).
- **On a v1 registry** these three calls and the view do not exist (they fail like the other v2-only calls, see [Compatibility](#compatibility)), and SDK 1.3.0 no longer exposes v1's `transferProject`. To move a project on a v1 proxy, encode the v1 call yourself (`new Interface(["function transferProject(uint64 projectId, uint64 toWatcherId)"]).encodeFunctionData("transferProject", [projectId, toWatcherId])`) and send it from the source watcher owner, or use SDK 1.2.0.

**Suspension (registry owner only).** The signer must be `sdk.read.getOwner()`.

```typescript
await ownerSdk.watchers.suspendWatcher(watcherId, "Under compliance review");
console.log(await ownerSdk.read.isWatcherSuspended(watcherId)); // true

// While suspended: attest / createProject / proposeProjectTransfer / acceptProjectTransfer
// (from or to it) revert with WatcherIsSuspended (cancelProjectTransfer is allowed). Replacements (overwriteAttestation), attester management and metadata still work.
// History is never deleted and suspension itself changes no total, but replacements stay allowed,
// so per-project / per-watcher totals can still change while suspended.

await ownerSdk.watchers.unsuspendWatcher(watcherId);
```

<a id="suspension-and-global-totals"></a>

#### Suspension and global totals

This section is self-contained; it restates the rule from the core repository's README, section "Suspension and global totals" ([anchor `#subgraph-suspension`](https://github.com/Suno-Finance/energy-attestation-service/blob/registry-v2.0.0/README.md#subgraph-suspension), tag `registry-v2.0.0` of the [core repository](https://github.com/Suno-Finance/energy-attestation-service)), so you do not need to open it.

**On-chain.** The registry has **no protocol-wide accumulator**: it stores totals per project and per watcher only. Suspending a watcher changes no stored total and deletes nothing. Protocol-wide figures exist only in the subgraph, which computes them itself.

**What the subgraph excludes (current state, not attestation time).** `Protocol.totalGeneratedWh`, `Protocol.totalConsumedWh`, `Protocol.totalAttestations` and `EnergyType.totalGeneratedWh` (what `getProtocol()` and `getEnergyTypes()` return) count only watchers that are **not suspended right now**. `Protocol.totalWatchers` and `Protocol.totalProjects` count registrations and are **not affected**.

**What stays visible.** Every per-watcher, per-project, per-attestation and daily-snapshot figure of a suspended watcher keeps its exact value (`getWatchers`, `getProjects`, `getActiveAttestations`, `getDailyEnergy`, `getDailySnapshots` and `checkProjectIntegrity` are **not** filtered by suspension).

**Timing.** `WatcherSuspended` subtracts the watcher's whole current contribution from the globals; `WatcherUnsuspended` adds the watcher's figures _at that moment_ back. So while a watcher is suspended its entire history is out of the global totals, and after it is unsuspended all of it is back, including replacements made in between.

**`suspendWatcher(watcherId, reason)` rules.** `reason` is a free-text string published in the `WatcherSuspended` event: the registry and the SDK impose no length limit and accept an empty string. The call is registry-owner only and reverts with `WatcherNotRegistered` for an unknown or unregistered watcher and with `WatcherIsSuspended` if it is already suspended (`unsuspendWatcher` reverts with `WatcherNotSuspended` if it is not). The SDK adds no `ConfigurationError` checks of its own to these v2 writes.

**Transfers and suspension.** The registry rejects `proposeProjectTransfer` and `acceptProjectTransfer` when either watcher is suspended (a proposal made before a suspension cannot be accepted during it; `cancelProjectTransfer` stays allowed), so a project can only change watchers while both are active. Per the core documentation the subgraph moves the project's totals from the old watcher to the new one at that moment, so a watcher suspended later keeps (and has excluded from the global totals) only the projects it holds then; a project moved before the suspension counts under its new watcher, as the reconciliation recipe assumes.

**What else suspension does and does not block.** Blocked: `attest`, `attestBatch` and `attestZeroPeriod` (they are new attestations), `createProject`, and `proposeProjectTransfer` / `acceptProjectTransfer` from or to the watcher. Not blocked (the registry code has no suspension check): `deregisterProject`, `transferWatcherOwnership` / `acceptWatcherOwnership`, attester management, metadata, replacements and `cancelProjectTransfer`.

**Replacements while suspended.** The registry allows `overwriteAttestation` for a suspended watcher (new attestations, `createProject` and project transfer proposals or accepts involving it revert). A replacement changes the per-watcher, per-project, per-type-per-watcher and daily-snapshot figures as usual but does **not** touch `Protocol` or `EnergyType` while the watcher is suspended; it is included when the watcher is unsuspended.

**Daily snapshots.**

- `getDailySnapshots` returns the subgraph's `DailyEnergySnapshot` rows: **one row per project per UTC day** (`id` is `"<projectId>-<YYYY-MM-DD>"`, each row carries `project: { id, name }`). Without `projectId` you get those rows for every project, **not** a pre-summed protocol row; a global series is the sum of the rows of a day.
- They **include suspended watchers** (no filtering) and are **net of replacements**: a replacement subtracts the replaced attestation's own distribution and adds the new one, so replaced attestations contribute nothing. `attestationCount` of a row is the number of active attestations touching that day.
- A reading is assigned whole to the UTC day in which it starts (see [Daily snapshots are UTC days](#daily-snapshots-are-utc-days-local-days-from-readings)). If an attestation has no (or inconsistent) readings the subgraph spreads its energy proportionally over the UTC days of its period instead.
- Periods outside year 9999, or longer than 3660 days on the proportional path, get no snapshot (totals still follow the events).

**A global or per-energy-type chart that reconciles with `getProtocol()` / `getEnergyTypes()`.** Because the snapshots include suspended watchers and the global totals do not, sum only the projects whose watcher is not suspended now:

```typescript
import { EnergyQuery } from "energy-attestation-sdk";

// query: an EnergyQuery on a deployment WITH registry v2 support (see "Subgraph URLs")
async function reconcile(query: EnergyQuery): Promise<void> {
  // 1. Projects that count: their watcher is not suspended right now. (iterateProjects pages with
  //    `skip`, capped at 5000 by The Graph: beyond that, loop over the watcher ids on-chain, `1 .. getNextWatcherId() - 1`, with `{ watcherId }`.)
  const counted = new Map<string, string | null>(); // projectId -> energy type id (null = consumer)
  for await (const project of query.iterateProjects({ includeWatcherSuspension: true })) {
    if (!project.watcher.suspended) counted.set(project.id, project.energyType?.id ?? null);
  }

  // 2. Sum their daily snapshots. One project per query keeps each query far below The Graph's
  //    5000-row `skip` cap (a project has at most a few thousand days).
  const generatedByDay = new Map<string, bigint>();
  const consumedByDay = new Map<string, bigint>();
  const generatedByType = new Map<string, bigint>();
  let generated = 0n;
  let consumed = 0n;
  for (const [projectId, typeId] of counted) {
    for await (const row of query.iterateDailySnapshots({ projectId })) {
      const g = BigInt(row.generatedWh);
      const c = BigInt(row.consumedWh);
      generated += g;
      consumed += c;
      generatedByDay.set(row.date, (generatedByDay.get(row.date) ?? 0n) + g);
      consumedByDay.set(row.date, (consumedByDay.get(row.date) ?? 0n) + c);
      if (typeId !== null) generatedByType.set(typeId, (generatedByType.get(typeId) ?? 0n) + g);
    }
  }

  // 3. Compare with the subgraph's global figures.
  const protocol = await query.getProtocol();
  console.log(
    "generated matches:",
    protocol !== null && BigInt(protocol.totalGeneratedWh) === generated,
  );
  console.log(
    "consumed matches:",
    protocol !== null && BigInt(protocol.totalConsumedWh) === consumed,
  );
  for (const type of await query.getEnergyTypes()) {
    console.log(type.name, BigInt(type.totalGeneratedWh) === (generatedByType.get(type.id) ?? 0n));
  }
  // generatedByDay / consumedByDay are the chart series (UTC days).
}
```

Equality is guaranteed only under the subgraph's own invariants: no period skipped as out of range, no replacement of a legacy (pre-v2) attestation whose `oldEnergyWh` differed from the indexed energy (for such an attestation the registry has no record, so it trusts the value the resolver passes, the sum of the old attestation's readings; you cannot set it through the SDK), and the queries not racing the indexer (they are not pinned to one block; re-run on a mismatch). On a deployment without v2 support there is no suspension concept: every watcher counts, `includeWatcherSuspension` fails with `SubgraphSuspensionFieldsMissingError`, and you drop the filter.

On a deployment that indexed replacements without their readings (`readings: []`, see the CHANGELOG notes), `getDailyEnergy` lists them as `unresolved` / `empty_readings` and `checkProjectIntegrity` reports `ATTESTATION_READINGS_EMPTY`; what that deployment's own daily snapshots did for them is decided by its handler (the current handler spreads the energy proportionally), so day-level figures can differ from a readings-based series until it is redeployed.

Handling a suspended watcher's failed attestation:

```typescript
import { ContractRevertError, ContractErrorCode } from "energy-attestation-sdk";

try {
  await sdk.attestations.attest(params);
} catch (e) {
  if (e instanceof ContractRevertError && e.errorName === ContractErrorCode.WatcherIsSuspended) {
    console.error(e.description); // plain-language explanation (see "Error Handling")
  }
}
```

**Attestation records and project context.**

```typescript
const rec = await sdk.read.getAttestationRecord(uid);
// v2 attestation: { toTimestamp: 1704258000n, energyWh: 1234n, exists: true }
// unknown UID or recorded before the v2 upgrade: { toTimestamp: 0n, energyWh: 0n, exists: false }

const ctx = await sdk.read.getProjectContext(projectId);
// { registered: true, watcherId: 4n, energyType: 1 }
```

A replacement subtracts the stored `energyWh` of the replaced attestation; for attestations recorded before the upgrade (no record) the registry falls back to the value the resolver passes. `EnergyReplaced.oldEnergyWh` is always the value actually subtracted.

<a id="decoding-events-and-reverts"></a>

**Decoding registry events** (any log emitted by the registry proxy, from a receipt or `provider.getLogs`). `decodeRegistryEvent` decodes **every** event in the registry ABI (25, listed below) by `topic0` and returns `null` for anything else (including EAS and resolver logs, or malformed data). It does **not** check `log.address`: a look-alike contract that emits an event with the same signature decodes too, so filter on the registry proxy address yourself:

```typescript
import {
  Network,
  decodeRegistryEvent,
  getNetworkConfig,
  type RegistryV2Events,
} from "energy-attestation-sdk";

// If you built the SDK with a `registryAddress` override, filter on THAT address:
// `getNetworkConfig` returns only the built-in address, not your override.
const registryAddress = getNetworkConfig(Network.AMOY).registry;
for (const log of receipt.logs) {
  if (log.address.toLowerCase() !== registryAddress?.toLowerCase()) continue; // not the registry proxy
  const ev = decodeRegistryEvent(log); // null if it is not a registry event
  if (ev?.name === "WatcherSuspended") {
    const { watcherId, reason } = ev.args as unknown as RegistryV2Events["WatcherSuspended"];
    console.log(`watcher ${watcherId} suspended: ${reason}`);
  }
}
```

`ev.args` is keyed by the ABI argument names; unsigned integers are `bigint`, addresses and `bytes32` are `string`, arrays are arrays. `RegistryV2Events` types only the six v2 events; for the others use the table (cast the same way, or read the fields as `unknown`).

| Event                                               | Arguments (`indexed` in the log topics)                                                                                                                                            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WatcherRegistered`                                 | `watcherId` (indexed), `name`, `owner` (indexed)                                                                                                                                   |
| `WatcherOwnershipTransferStarted`                   | `watcherId` (indexed), `currentOwner` (indexed), `pendingOwner` (indexed). **v2**                                                                                                  |
| `WatcherOwnershipTransferred`                       | `watcherId` (indexed), `previousOwner` (indexed), `newOwner` (indexed). On v2 fires on **accept**                                                                                  |
| `WatcherSuspended`                                  | `watcherId` (indexed), `reason`. **v2**                                                                                                                                            |
| `WatcherUnsuspended`                                | `watcherId` (indexed). **v2**                                                                                                                                                      |
| `WatcherAttesterAdded` / `Removed`                  | `watcherId` (indexed), `attester` (indexed)                                                                                                                                        |
| `ProjectRegistered`                                 | `projectId` (indexed), `watcherId` (indexed), `name`, `energyType`                                                                                                                 |
| `ProjectDeregistered`                               | `projectId` (indexed)                                                                                                                                                              |
| `ProjectTransferProposed`                           | `projectId` (indexed), `fromWatcherId` (indexed), `toWatcherId` (indexed), `proposer`. **v2**                                                                                      |
| `ProjectTransferCancelled`                          | `projectId` (indexed), `fromWatcherId` (indexed), `toWatcherId` (indexed). **v2**                                                                                                  |
| `ProjectTransferred`                                | `projectId` (indexed), `fromWatcherId` (indexed), `toWatcherId` (indexed). On v2 fires on **accept**                                                                               |
| `ProjectMetadataURISet`                             | `projectId` (indexed), `uri`                                                                                                                                                       |
| `AttesterAdded` / `AttesterRemoved`                 | `projectId` (indexed), `attester` (indexed)                                                                                                                                        |
| `EnergyAttested`                                    | `projectId` (indexed), `uid` (indexed), `fromTimestamp`, `toTimestamp`, `energyWh`, `attester` (indexed), `energyType`, `metadataURI`, `readings` (`bigint[]`)                     |
| `EnergyReplaced`                                    | `projectId` (indexed), `oldUid` (indexed), `newUid`, `fromTimestamp`, `toTimestamp`, `oldEnergyWh`, `newEnergyWh`, `attester` (indexed), `metadataURI`, `newReadings` (`bigint[]`) |
| `EnergyTypeRegistered` / `Removed`                  | `id` (indexed), `name`                                                                                                                                                             |
| `EnergyTypeAdminTransferStarted`                    | `currentAdmin` (indexed), `pendingAdmin` (indexed). **v2**                                                                                                                         |
| `EnergyTypeAdminTransferred`                        | `previousAdmin` (indexed), `newAdmin` (indexed). On v2 fires on **accept**                                                                                                         |
| `ResolverAuthorized` / `Deauthorized`               | `resolver` (indexed)                                                                                                                                                               |
| `OwnershipTransferStarted` / `OwnershipTransferred` | `previousOwner` (indexed), `newOwner` (indexed): the **registry** owner's two-step transfer                                                                                        |
| `Upgraded`, `Initialized`                           | `implementation` (indexed) / `version`: the UUPS proxy and initializer events                                                                                                      |

`EnergyRevoked` was removed from the SDK's `ENERGY_REGISTRY_ABI` (no registry version ever emitted it). EAS events (`Attested`, `Revoked`) are not decoded by the SDK; use the EAS ABI from `@ethereum-attestation-service/eas-contracts` for them.

**Decoding raw revert data** (for example from a Safe transaction simulation, an `eth_call` result or a tracer). `decodeRevertData(data)` turns revert data into a `ContractRevertError`, the same class the write methods throw, with the fields `errorName`, `errorArgs` (bigints as strings), `rawData`, `source` (`"registry" | "resolver" | "unknown"`), `matchedSources` and `description`. The decoding is not identical to the write path; see the last sentences of this paragraph. It first decodes the two standard Solidity errors: `Error(string)` gives `errorName: "Error"` with `errorArgs: { message }`, and `Panic(uint256)` gives `errorName: "Panic"` with `errorArgs: { code }` (a decimal string), both with `source: "unknown"` (`ContractErrorCode.Error` / `ContractErrorCode.Panic`). Then it tries the registry ABI, then the resolver ABI (both exported: `ENERGY_REGISTRY_ABI` holds the registry's custom errors, including the OpenZeppelin ones it inherits; `ENERGY_ATTESTATION_RESOLVER_ABI` the resolver's). Data that matches nothing gives `errorName: "UnknownError"`, `source: "unknown"`. **`source` is the first ABI that matched, not proof of which contract reverted:** `ProjectNotRegistered`, `OwnableUnauthorizedAccount` and `OwnableInvalidOwner` exist in both ABIs, and `AccessDenied`, `InvalidLength`, `InsufficientValue` and `NotPayable` come from EAS's `SchemaResolver` base; `matchedSources` lists every ABI that contains the selector (`["registry", "resolver"]` for the shared ones). The input must be `0x` plus an even number of hex digits, at least 4 bytes; empty (`"0x"`), too short or odd-length data throws `TypeError`. **Only `decodeRevertData` computes `matchedSources` and decodes `Error` / `Panic`.** The errors thrown by the write methods carry `matchedSources: [source]` (`[]` when unknown) and report `Error(string)` / `Panic(uint256)` as `UnknownError`; for example `ProjectNotRegistered` has `matchedSources` `["registry"]` from a write method and `["registry", "resolver"]` from `decodeRevertData`.

```typescript
import { ContractErrorCode, decodeRevertData } from "energy-attestation-sdk";

declare const revertData: string; // "0x..." from a Safe simulation, tracer or provider.call error

const failure = decodeRevertData(revertData);
if (failure.errorName === ContractErrorCode.WatcherIsSuspended) {
  console.error(failure.description); // plain-language explanation
} else {
  console.error(failure.errorName, failure.errorArgs, failure.source);
}
```

**Suspension in subgraph queries (opt-in).** The suspension fields exist only on subgraph deployments with registry v2 support, so the default selections of `getWatcher`, `getWatchers`, `iterateWatchers`, `getProject` and `getProjects` do **not** include them and keep working on older deployments. Ask for them explicitly: `getWatchers({ includeSuspension: true })` (adds `suspended`, `suspendedReason`, `suspendedAt` to each watcher), `getWatchers({ suspended: true })` (filter; implies the fields), `getWatcher(id, { includeSuspension: true })`, `getProjects({ includeWatcherSuspension: true })` / `getProject(id, { includeWatcherSuspension: true })` (adds `watcher.suspended`). On an older deployment these calls reject with `this subgraph deployment predates registry v2 suspension fields`; `isSubgraphMissingSuspensionFields(error)` is the exported rule that recognises the underlying GraphQL error ("has no field `suspended`") so you can tell it from a transient failure. `getWatcherSuspension(id)` returns at most 100 suspension episodes, oldest first, and sets `suspensionsTruncated: true` when there are more.

**Telling an old subgraph from a transient error.** The opt-in calls throw `SubgraphSuspensionFieldsMissingError` (exported; `message` "this subgraph deployment predates registry v2 suspension fields…", the SDK's own, already redacted query error in `cause`). `isSubgraphMissingSuspensionFields(error)` returns `true` for that class **and** for the raw GraphQL texts listed below, so it works on either shape.

**Old-subgraph error texts matched** by `isSubgraphMissingSuspensionFields` (case-insensitive, anchored to the quoted field name, never across separate GraphQL errors): graph-node ``has no field `suspended` `` (also `suspendedReason`, `suspendedAt`, `pendingOwner`, `suspensions`, and the project-transfer fields `pendingTransferTo`, `pendingTransferProposer`), graphql-js `Cannot query field "suspended"`, and, best effort and not verified against graph-node source, the `where` forms `Field "suspended" is not defined by type "Watcher_filter"` / `Unknown field `suspended` ... Watcher_filter`.

**Where the subgraph is specified.** The core repository ([https://github.com/Suno-Finance/energy-attestation-service](https://github.com/Suno-Finance/energy-attestation-service)) holds the subgraph source (`subgraph/schema.graphql`, `subgraph/src/mapping.ts`) and its README section "Subgraph". The suspension rule is restated in full above; the entity field shapes the SDK returns are in [Subgraph entity shapes](#subgraph-entity-shapes). Which deployment URL to use, and which ones already have the v2 schema, is the subject of [Subgraph URLs](#subgraph-urls).

#### Using the SDK from a public web app

All of these are `EnergyQuery` calls (no wallet, no RPC); use a deployment with registry v2 support for the suspension parts (see [Subgraph URLs](#subgraph-urls)). In a browser, never ship the Graph API key: point `subgraphUrl` at a relative path of your own proxy that adds the key server side and omit `apiKey` (see [Subgraph URLs](#subgraph-urls)).

| Need                              | Call                                                                                            | Notes                                                                                                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global totals                     | `getProtocol()`, `getEnergyTypes()`                                                             | Generated/consumed energy and attestation totals **exclude** suspended watchers; `totalWatchers` and `totalProjects` count registrations and are not affected ([rule](#suspension-and-global-totals))                                                                                    |
| Per-watcher figures               | `getWatchers({ includeSuspension: true, orderBy: "totalGeneratedWh" })`, `getWatcher(id, …)`    | Keep their exact values while suspended                                                                                                                                                                                                                                                  |
| Suspended notice                  | `suspended` / `suspendedReason` from the call above; `getWatcherSuspension(id)` for the history | Show a banner; do not hide the watcher                                                                                                                                                                                                                                                   |
| Projects with their watcher state | `getProjects({ includeWatcherSuspension: true })`                                               | There is no fallback on a subgraph without v2 support (it has no suspension data at all; `getWatcher(id, { includeSuspension: true })` and `getWatcherSuspension` fail there with the same "predates" error). With an RPC, `sdk.read.isWatcherSuspended(watcherId)` gives the live flag. |
| Daily series                      | `getDailyEnergy(projectId, { timeZone })`, `getActiveAttestations({ projectId })`               | Per project; not filtered by suspension; replaced attestations are excluded. A global chart that reconciles with `getProtocol()` is built from `getDailySnapshots`, see [the recipe](#suspension-and-global-totals)                                                                      |

A suspension notice needs the suspension fields; to detect an old deployment up front instead of waiting for a call to fail, use the probe in [Subgraph URLs](#subgraph-urls). `getWatcherSuspension(id)` returns `null` when the subgraph has no watcher with that id, and for a watcher that was never suspended it returns `suspended: false`, `suspendedReason: null`, `suspendedAt: null` and `suspensions: []`. `suspendedAt` and the episode fields `suspendedAt` / `unsuspendedAt` are block timestamps as **Unix-second strings**; `*Block` fields are block numbers as strings.

`iterateActiveAttestations` (and therefore `getDailyEnergy`) pages with a keyset cursor in the default order (`fromTimestamp` ascending), so it is not subject to The Graph's 5000-record `skip` cap. A custom `orderBy` / `orderDirection` falls back to `skip` paging, which is capped and not safe against replacements landing mid-scan.

A runnable end-to-end version of the snippets above (two-step handover, two-step project transfer, event decoding, suspension) is in [`examples/registry-v2.ts`](examples/registry-v2.ts); it needs testnet keys through environment variables and is type-checked by `npm run typecheck`, which also type-checks every `typescript` code block of this README (`npm run check:docs`).

**Indexers and the UID rule.** Anything that follows replacement chains or maps periods to attestations assumes EAS UIDs are never reused. The exact off-chain rule that detects violations (every UID introduced once, `bytes32(0)` never valid, ordering by `(blockNumber, logIndex)`, seen-set scoped to one proxy on one chain, reorg handling) is specified in the [core repository](https://github.com/Suno-Finance/energy-attestation-service), README section "How it works", item 10 ("Trust model") paragraph "UIDs recorded by v1 and a directly authorized resolver" and its "For indexers" note and `docs/UPGRADE-v2.md` section "Legacy UIDs", with a reference implementation in `test/uidRule.ts`. The SDK does not implement it; `getReplacementUID` chains should stop at a UID already seen.

---

### Registry v2 coverage (fit check)

Every public capability of the registry v2 core and the SDK API that exposes it. "Test" files are under `test/`.

| Core feature                                                                                                                                                                | SDK API                                                                                                                                                  | Test                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `acceptWatcherOwnership(watcherId)`                                                                                                                                         | `sdk.watchers.acceptWatcherOwnership`, `estimateAcceptWatcherOwnershipGas`                                                                               | `registry-v2.test.ts` "WatcherModule v2 write helpers"                                     |
| `transferWatcherOwnership` (now step 1, `ZeroAddress`, overwrite pending)                                                                                                   | `sdk.watchers.transferWatcherOwnership` (same signature)                                                                                                 | `modules/watcher.test.ts`, `registry-v2.test.ts`                                           |
| `getPendingWatcherOwner(watcherId)`                                                                                                                                         | `sdk.read.getPendingWatcherOwner`                                                                                                                        | `registry-v2.test.ts` "ReadModule v2 views"                                                |
| `acceptEnergyTypeAdmin()`                                                                                                                                                   | `sdk.energyTypes.acceptEnergyTypeAdmin`, `estimateAcceptEnergyTypeAdminGas`                                                                              | `registry-v2.test.ts` "EnergyTypeModule v2 write helpers"                                  |
| `transferEnergyTypeAdmin` (now step 1)                                                                                                                                      | `sdk.energyTypes.transferEnergyTypeAdmin`                                                                                                                | `modules/energy-type.test.ts`, `registry-v2.test.ts`                                       |
| `getPendingEnergyTypeAdmin()`                                                                                                                                               | `sdk.read.getPendingEnergyTypeAdmin`                                                                                                                     | `registry-v2.test.ts`                                                                      |
| `registerEnergyType` rejects an already registered id                                                                                                                       | `sdk.energyTypes.registerEnergyType` (id 0 rejected before sending; `EnergyTypeAlreadyRegistered` decoded)                                               | `registry-v2.test.ts`, `modules/energy-type.test.ts`                                       |
| `suspendWatcher(watcherId, reason)` (registry owner)                                                                                                                        | `sdk.watchers.suspendWatcher`, `estimateSuspendWatcherGas`                                                                                               | `registry-v2.test.ts`                                                                      |
| `unsuspendWatcher(watcherId)` (registry owner)                                                                                                                              | `sdk.watchers.unsuspendWatcher`, `estimateUnsuspendWatcherGas`                                                                                           | `registry-v2.test.ts`                                                                      |
| `isWatcherSuspended(watcherId)`                                                                                                                                             | `sdk.read.isWatcherSuspended(id, blockTag?)`                                                                                                             | `registry-v2.test.ts`                                                                      |
| Two-step project transfer: `proposeProjectTransfer`, `acceptProjectTransfer(projectId, expectedToWatcherId)`, `cancelProjectTransfer`; v1 `transferProject` removed         | `sdk.projects.proposeProjectTransfer`, `acceptProjectTransfer`, `cancelProjectTransfer` and their `estimate*Gas`; `transferProject` removed from the SDK | `modules/project.test.ts`, `project-transfer.test.ts`                                      |
| `getPendingProjectTransfer(projectId)`; subgraph `Project.pendingTransferTo` / `pendingTransferProposer`                                                                    | `sdk.read.getPendingProjectTransfer`; `query.getPendingProjectTransfer`                                                                                  | `project-transfer.test.ts`                                                                 |
| Suspension blocks `recordAttestation`, `registerProject`, project transfer propose/accept; replacements allowed                                                             | `WatcherIsSuspended` decoded for `attest`, `createProject`, `proposeProjectTransfer`, `acceptProjectTransfer`; docs on each method                       | `registry-v2.test.ts` (error decoding); on-chain behavior is core-tested                   |
| Suspended watcher in the subgraph (global totals exclude it)                                                                                                                | `query.getWatcherSuspension`; `checkProjectIntegrity` flags it (`watcherSuspended`, `WATCHER_SUSPENDED`)                                                 | `registry-v2.test.ts` "integrity check and suspension", "EnergyQuery.getWatcherSuspension" |
| `getAttestationRecord(uid)`, `hasAttestationRecord(uid)`                                                                                                                    | `sdk.read.getAttestationRecord`, `hasAttestationRecord`                                                                                                  | `registry-v2.test.ts`                                                                      |
| `getProjectContext(projectId)`                                                                                                                                              | `sdk.read.getProjectContext`                                                                                                                             | `registry-v2.test.ts`                                                                      |
| Events `WatcherSuspended`, `WatcherUnsuspended`, `WatcherOwnershipTransferStarted`, `EnergyTypeAdminTransferStarted`, `ProjectTransferProposed`, `ProjectTransferCancelled` | `decodeRegistryEvent`, `RegistryV2Events`, `ENERGY_REGISTRY_ABI`                                                                                         | `registry-v2.test.ts` "decodeRegistryEvent", `events.test.ts`, `project-transfer.test.ts`  |
| `EnergyRevoked` removed                                                                                                                                                     | removed from the ABI and tests                                                                                                                           | `events.test.ts`, `registry-v2.test.ts` "ABI surface"                                      |
| 14 new custom errors (listed in [Common contract errors](#common-contract-errors), marked v2)                                                                               | `ContractErrorCode.*`, `ContractRevertError.description`                                                                                                 | `registry-v2.test.ts` "typed errors for the v2 custom errors", `project-transfer.test.ts`  |
| Raw revert data from a Safe / tracer                                                                                                                                        | `decodeRevertData`, `ENERGY_ATTESTATION_RESOLVER_ABI`                                                                                                    | `errors.test.ts` "decodeRevertData"                                                        |
| `recordAttestation`, `recordReplacement`, `recordRevocation` (resolver-only)                                                                                                | Not exposed on purpose: only an authorized resolver can call them; use `attest` / `overwriteAttestation`                                                 | n/a                                                                                        |
| `authorizeResolver`, `deauthorizeResolver`, `upgradeToAndCall`, `transferOwnership` / `acceptOwnership` (registry owner)                                                    | Not exposed: owner operations done through a Safe / the core repo's scripts. Reads: `read.getOwner`, `getPendingOwner`, `isAuthorizedResolver`           | n/a                                                                                        |

---

## Configuration

The SDK supports two initialization methods:

- **`EnergySDK.fromPrivateKey(config)`** — for Node.js scripts, IoT devices, and backends
- **`EnergySDK.fromSigner(config)`** — for browser wallets (MetaMask, WalletConnect) and any ethers `AbstractSigner`, including a key-less `VoidSigner` for read-only use (see [Integrity monitor](#integrity-monitor)). A Safe / multisig cannot sign through an ethers signer: for its owner-only calls encode the calldata instead (see [Safe / multisig calldata](#registry-v2-two-step-ownership-suspension-attestation-records))

### `PrivateKeySDKConfig`

| Field             | Type          | Required | Description                                                      |
| ----------------- | ------------- | -------- | ---------------------------------------------------------------- |
| `privateKey`      | `string`      | Yes      | Hex-encoded private key (with or without 0x)                     |
| `network`         | `Network`     | Yes      | Target network — determines all default addresses and RPC        |
| `rpcUrl`          | `string`      | No       | JSON-RPC endpoint URL. Defaults to the network's public RPC.     |
| `registryAddress` | `string`      | No       | EnergyRegistry **proxy** address. Auto-resolved if available.    |
| `schemaUID`       | `string`      | No       | EAS schema UID (bytes32). Auto-resolved if available.            |
| `easAddress`      | `string`      | No       | EAS core contract address. Auto-resolved if available.           |
| `tx`              | `TxFeeConfig` | No       | Optional fee policy for write transactions (EIP-1559 overrides). |

> **Note:** `registryAddress` must always point to the **proxy** address (the permanent address printed by `deploy.ts`), never the implementation address.

### `SignerSDKConfig`

| Field             | Type             | Required | Description                                                      |
| ----------------- | ---------------- | -------- | ---------------------------------------------------------------- |
| `signer`          | `AbstractSigner` | Yes      | An ethers.js signer with an attached provider                    |
| `network`         | `Network`        | Yes      | Target network — determines all default addresses                |
| `registryAddress` | `string`         | No       | EnergyRegistry **proxy** address. Auto-resolved if available.    |
| `schemaUID`       | `string`         | No       | EAS schema UID (bytes32). Auto-resolved if available.            |
| `easAddress`      | `string`         | No       | EAS core contract address. Auto-resolved if available.           |
| `tx`              | `TxFeeConfig`    | No       | Optional fee policy for write transactions (EIP-1559 overrides). |

> `rpcUrl` is not needed for `fromSigner` — the signer carries its own provider.
>
> **Requirements:** The signer must have an attached provider (`signer.provider !== null`). If using a bare `Wallet` instance without a provider, attach one first: `wallet.connect(provider)`. Additionally, the signer's chain ID must match the configured `network` — if they differ, `fromSigner` throws a `ConfigurationError` immediately.

### `Transaction Fee Policy`

To avoid low-tip rejections on some RPCs/networks, the SDK applies a safe fee policy to all write calls (`create*`, `attest*`, `revoke*`, etc.). All supported networks use EIP-1559 fee pricing — the SDK fetches the current base fee directly via `eth_getBlockByNumber` (not `eth_maxPriorityFeePerGas`) to avoid compatibility warnings with certain wallet providers (e.g. MetaMask on Celo).

Default behavior:

- `minPriorityFeeGwei: 25`
- `maxFeeMultiplier: 2`

Optional config type:

```typescript
type TxFeeConfig = {
  minPriorityFeeGwei?: number; // minimum priority fee (tip) in gwei — EIP-1559 networks only
  maxFeeMultiplier?: number; // multiplier applied to the current base fee
  retryCount?: number; // retry attempts for send failures (default: 0)
  retryDelayMs?: number; // initial delay in ms; doubles each retry (default: 1000)
  onTransactionSent?: (txHash: string) => void; // called with each hash before the receipt wait
  receiptTimeoutMs?: number; // bound on each receipt wait in ms, 1..2147483647 (default: none)
};
```

Example override:

```typescript
import { EnergySDK, Network } from "energy-attestation-sdk";

const sdk = await EnergySDK.fromSigner({
  signer,
  network: Network.CELO,
  tx: {
    minPriorityFeeGwei: 30,
    maxFeeMultiplier: 2,
  },
});
```

**What `retryCount` does (exactly).** The default is `0`: no retry. When set, it applies **only** to the writes that go through the SDK's shared sender: every method of `sdk.watchers`, `sdk.projects`, `sdk.attesters` and `sdk.energyTypes`. It does **not** apply to `sdk.attestations` (`attest`, `attestZeroPeriod`, `attestBatch`, `overwriteAttestation`, `revokeAttestation`), which send once. A retry covers the whole attempt (fee lookup, send and waiting for the receipt) and happens for every failure that carries no revert `data`: connection errors, timeouts, rate limits, but also a failure while _waiting_ for a receipt, after the transaction was already broadcast. So a retry **can broadcast the same call a second time** even though the first was mined; for a non-idempotent call such as `createWatcher` or `createProject` that can create a duplicate. A deterministic contract revert (it carries `data`) is never retried. Leave `retryCount` at `0` unless the call is safe to repeat. `TransactionError` carries `originalError` (the raw ethers error) and `txHash`: the **last transaction hash the SDK received** from the node for that call. `undefined` means the SDK never received a hash; it does **not** prove that nothing was broadcast (for example the response to `eth_sendRawTransaction` may have been lost). After a timeout look the hash up (`await provider.getTransactionReceipt(error.txHash)`, or an explorer) to learn whether it was mined. `ContractRevertError` carries the same optional `txHash` (a transaction that was broadcast and then reverted, or an earlier retry attempt that was broadcast before a later attempt hit a revert, for instance at gas estimation); it is `undefined` when the SDK never received a hash. With `retryCount > 0` an earlier attempt's hash is kept if a later attempt fails before sending or with a revert, but when several attempts were broadcast only the newest hash is reported, which is one more reason to keep `retryCount` at `0` for non-idempotent calls. For an attestation you can also check the effect itself: `sdk.read.getAttestedPeriodUID(projectId, fromTimestamp, toTimestamp)` is non-zero once it was recorded. The SDK waits for the ethers default of **1 confirmation** and has no option to change it. By default **receipt waits have no timeout** (the SDK calls `tx.wait()` without a timeout argument), so a transaction that is never mined (or a dropped connection that is never reported) can leave the returned promise pending for a long time; the "timeout" cases above are then errors your provider raises, not a limit the SDK sets. Two opt-in hooks change that (see the next paragraph). With `retryCount > 0`, a user rejection in a browser wallet carries no revert `data`, so it is retried like any other non-revert failure (the user is prompted again): keep `retryCount` at `0` for interactive wallets.

**Transaction hooks (`onTransactionSent`, `receiptTimeoutMs`).** Both are optional fields of `tx` and apply to **every** write (the shared sender of `sdk.watchers`, `sdk.projects`, `sdk.attesters`, `sdk.energyTypes`, and the `sdk.attestations` writes); without them nothing changes. `onTransactionSent(txHash)` is called as soon as the node returns the hash of a transaction, before the SDK waits for its receipt: persist it so that a later failure can always be looked up. It is called once per broadcast (twice for `overwriteAttestation`: replacement, then revoke; once per attempt with `retryCount > 0`), it is not awaited, and anything it throws or rejects with is ignored. It is not called when the node returned no hash. `receiptTimeoutMs` (an integer from 1 to 2147483647, the largest delay `setTimeout` supports, about 24.8 days; otherwise the factory throws `ConfigurationError`) bounds each receipt wait: when it elapses the write throws `ReceiptTimeoutError`, a subclass of `TransactionError` whose `txHash` is the transaction being waited for (or, if that attempt returned no hash, the last hash the SDK received for the call) and whose message says it **may still be mined**. Look it up (`provider.getTransactionReceipt(error.txHash)`) before sending the call again. A receipt timeout is **never retried**, whatever `retryCount` is, because retrying would re-broadcast. For `overwriteAttestation` a timeout on either transaction follows the "Which of the two transactions failed?" procedure above.

```typescript
import { EnergySDK, Network, ReceiptTimeoutError } from "energy-attestation-sdk";

const sdk = await EnergySDK.fromPrivateKey({
  privateKey: process.env.PRIVATE_KEY!,
  network: Network.AMOY,
  tx: {
    onTransactionSent: (txHash) => console.log("sent", txHash), // e.g. store it in your database
    receiptTimeoutMs: 120_000,
  },
});

try {
  await sdk.attesters.addAttester(1, "0x0000000000000000000000000000000000000001");
} catch (error) {
  if (error instanceof ReceiptTimeoutError) {
    // Broadcast, not confirmed yet: check error.txHash before sending again.
    console.log(await sdk.read.isProjectAttester(1, "0x0000000000000000000000000000000000000001"));
  }
}
```

<a id="write-options"></a>

**Per-call overrides (`WriteOptions`).** Every write method (each method of `sdk.watchers`, `sdk.projects`, `sdk.attesters`, `sdk.energyTypes`, and `attest`, `attestBatch`, `attestZeroPeriod`, `overwriteAttestation`, `revokeAttestation` of `sdk.attestations`) takes an optional **last** argument with the same two hooks, so you can tell which call a hash belongs to or give one call a different bound. A field set there replaces the SDK-level `tx` value for that call only; a field left out keeps the SDK-level value; the next call without options is back on the SDK-level values. The rules do not change: the hook is called once per broadcast (for `overwriteAttestation` the per-call hook gets both hashes, replacement then revoke, and the per-call bound applies to both receipt waits), it is not awaited and its errors are ignored; `receiptTimeoutMs` must be an integer from 1 to 2147483647 (otherwise, or when `options` is not an object, for example `null` from plain JavaScript, the call throws `ConfigurationError` before any read or send) and a receipt timeout is never retried. Gas estimates (`estimate*Gas`) send nothing and take no options.

```typescript
type WriteOptions = {
  onTransactionSent?: (txHash: string) => void; // replaces tx.onTransactionSent for this call
  receiptTimeoutMs?: number; // replaces tx.receiptTimeoutMs for this call, 1..2147483647
};
```

```typescript
const projectId = 7n;
const toWatcherId = 3n;
await sdk.projects.proposeProjectTransfer(projectId, toWatcherId, {
  onTransactionSent: (txHash) => console.log("proposeProjectTransfer", projectId, txHash),
  receiptTimeoutMs: 300_000,
});

await sdk.attestations.attest(
  {
    projectId: 1,
    readings: [1500n],
    readingIntervalMinutes: 60,
    fromTimestamp: 1_700_000_000,
    method: "iot",
  },
  { onTransactionSent: (txHash) => console.log("attest", txHash) },
);
```

### `EnergyQueryConfig`

| Field         | Type      | Required | Description                                                                                                                          |
| ------------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `network`     | `Network` | Yes      | Target network — determines the default subgraph URL                                                                                 |
| `apiKey`      | `string`  | No\*     | Your personal API key from [The Graph Studio](https://thegraph.com/studio); sent as `Authorization: Bearer <key>`.                   |
| `subgraphUrl` | `string`  | No       | Override the default subgraph URL: a specific deployment, a self-hosted node or your own proxy. See [Subgraph URLs](#subgraph-urls). |

> `subgraphUrl` may be an `https://` URL, a relative proxy path (`/api/subgraph/<id>`) or an `http://` URL. The constructor throws `ConfigurationError` for embedded credentials (`user:pass@`), non-http(s) schemes, an `apiKey` that is not plain printable ASCII (whitespace, control characters and non-ASCII characters are rejected), and an `apiKey` that would be sent over plain `http` to a **public** host (scheme-relative `//host` and `/\\host` forms count as potentially http) (loopback, RFC1918, single-label docker names and `host.docker.internal` are exempt). This is stricter than 1.2.0. Error messages have the key and URL redacted on a best-effort basis and keep a safe error code (e.g. `ECONNREFUSED`); do not rely on that to log secrets.
>
> Dependency note: this repository overrides `ws` to a patched version for its own development installs. The override does not travel with the package; consumers get whatever `ws` their own `ethers` install resolves, unless they add their own override or pass their own provider (the SDK itself only uses HTTP `JsonRpcProvider`).

> \* The constructor does not require `apiKey`, but the hosted Graph gateway rejects requests without a valid one. Omit it only when `subgraphUrl` points at something that authenticates for you (your own proxy, a self-hosted node). Each developer brings their own free key; the subgraphs are shared infrastructure, you don't need to deploy your own.

```typescript
import { EnergyQuery, Network } from "energy-attestation-sdk";

const amoyQuery = new EnergyQuery({ network: Network.AMOY, apiKey: process.env.GRAPH_API_KEY });
const polygonQuery = new EnergyQuery({
  network: Network.POLYGON,
  apiKey: process.env.GRAPH_API_KEY,
});
const celoQuery = new EnergyQuery({ network: Network.CELO, apiKey: process.env.GRAPH_API_KEY });
```

### Supported Networks

| Network                | Enum              | Registry                                     | Schema UID                                                           | Default subgraph URL (registry v1 schema) |
| ---------------------- | ----------------- | -------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| Celo Mainnet           | `Network.CELO`    | `0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1` | `0xb9c136082a935b39c6e276ea137ac489bdc090aac17a116347c7ea90442ef7e0` | built in                                  |
| Polygon Mainnet        | `Network.POLYGON` | `0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1` | `0xb9c136082a935b39c6e276ea137ac489bdc090aac17a116347c7ea90442ef7e0` | built in                                  |
| Polygon Amoy (testnet) | `Network.AMOY`    | `0x059D4655941204cf6aaC1cF578Aa9dc5D3ed6B39` | `0x4673141c77c3d54962edf6ef7f25a0c62656f9bd08138b4c4f9561413c235435` | built in                                  |

All contract addresses, the schema UID, the default RPC and the default subgraph URL are auto-resolved for the three networks, so the SDK needs no configuration for writes and reads. For the **subgraph** there is one caveat that matters for registry v2: see the next section.

<a id="subgraph-urls"></a>

### Subgraph URLs

One consistent statement of what this release does (taken from `src/networks.ts` and the `EnergyQuery` constructor):

1. **Every supported network has a built-in default subgraph URL** (`https://gateway.thegraph.com/api/subgraphs/id/<id>`): Amoy `33b8nJcqxLyH96eSyyHC9vsdvHifUXejLzMEtqLeySBC`, Polygon `D8AgWoxUr3aDgWQCEy2hVeU8hnsrs5N3vmPSeGMphgEi`, Celo `9BM6kQzg7jtcbnphW7UXCGMmvJ2QtDkxnU8fqDYinUx1`. `new EnergyQuery({ network })` therefore never fails for lack of a URL on these networks; it throws `ConfigurationError` ("No subgraph URL available ...") only for a network without one, which cannot happen with the current `Network` enum.
2. **Those defaults are the existing deployments, which predate the registry v2 schema.** They have no suspension fields (`suspended`, `suspendedReason`, `suspendedAt`, `pendingOwner`, `suspensions`) and no project-transfer fields (`pendingTransferTo`, `pendingTransferProposer`) and their `Protocol` / `EnergyType` totals do not know about suspension. Everything in `EnergyQuery` that does not opt into suspension works on them.
3. **The registry v2 subgraph (the one with the suspension fields and the exclusion-aware global totals) is not deployed yet and its URL is not known to this SDK.** It is a new subgraph version that syncs from scratch, and its deployment is announced separately by the core team. **Until then, and whenever you need a specific deployment, pass `subgraphUrl` explicitly.** The SDK does not guess or rewrite the default table. If the new version were published under one of the existing subgraph ids the default URL would start serving it, but the SDK does not assume that: verify with the probe below.

**What the old deployments do once a network's registry is upgraded, and what is not known.** Taken from the core repository ([`docs/UPGRADE-v2.md`](https://github.com/Suno-Finance/energy-attestation-service/blob/registry-v2.0.0/docs/UPGRADE-v2.md), section "Off-chain consumers", tag `registry-v2.0.0`):

- A v1-schema subgraph left running after the on-chain upgrade **ignores the new v2 events** (suspensions, ownership/admin proposals and project transfer proposals/cancellations). Its suspension data, pending owner/admin, pending project transfers (`Project.pendingTransferTo` / `pendingTransferProposer`, read by `EnergyQuery.getPendingProjectTransfer`) and exclusion-aware global totals are therefore missing, as item 2 says. A completed transfer still emits the v1 event `ProjectTransferred` (on accept). The event signatures of the v1 events did not change.
- The core documentation does **not** say whether the old mappings stay correct for everything else under v2. Two behaviors changed in v2 and what an old mapping does with them is not documented: `EnergyReplaced.oldEnergyWh` is now the registry's stored value for v2 attestations, and `WatcherOwnershipTransferred` is now emitted only when the new owner accepts. Do not assume more than "non-suspension reads keep answering"; confirm figures you depend on with `checkProjectIntegrity` against the chain.
- **Replacement readings.** The mapping that indexes `EnergyReplaced.newReadings` belongs to the same unreleased subgraph code (version label 0.0.6, which the core docs say was never deployed). A deployment built before it returns `readings: []` for replacement attestations. The core documentation does not say whether the three current default deployments are such builds, and the SDK cannot know: treat them as affected until the core team says otherwise, and detect it per project (`checkProjectIntegrity` reports `ATTESTATION_READINGS_EMPTY`; `getDailyEnergy` lists the attestation in `unresolved` with reason `empty_readings`).
- **The v2 subgraph is a new version that is reindexed from the start block**, so it must fully resync before its figures are complete. The core team plans to deploy and sync it before each network's on-chain upgrade. Its URL is not known yet (item 3).

**How to tell whether a deployment has finished syncing.** `EnergyQuery` has **no public method for The Graph's `_meta`** (a known gap). Only `checkProjectIntegrity` reads it internally: its report carries `subgraphBlock` (the block the indexer has reached) and `hasIndexingErrors`. Compare `report.subgraphBlock` with the chain head (`await provider.getBlockNumber()`); a deployment still far behind has low totals. You can also POST the standard query `{ _meta { block { number } hasIndexingErrors } }` to your subgraph URL yourself.

**How to find or pass the right URL.**

1. Get the URL from the deployment announcement of the core team, or from The Graph Studio (the subgraphs are named `energy-attestation-service-polygon`, `energy-attestation-service-celo` and `energy-attestation-service-amoy` in the core repository): the production **Query URL** is `https://gateway.thegraph.com/api/subgraphs/id/<SUBGRAPH_ID>`. (Studio also shows a development query URL; it is for testing and rate limited.)
2. Pass it with `subgraphUrl`. Keep the API key **out of the URL**: pass it as `apiKey`, which the SDK sends as `Authorization: Bearer <key>` (a key embedded in the URL is redacted from error messages on a best-effort basis only).
3. Check what you got, up front instead of waiting for a call to fail:

```typescript
import { EnergyQuery, Network, isSubgraphMissingSuspensionFields } from "energy-attestation-sdk";

const query = new EnergyQuery({
  network: Network.POLYGON,
  subgraphUrl: process.env.SUBGRAPH_URL, // undefined falls back to the built-in default
  apiKey: process.env.GRAPH_API_KEY,
});

/** true: the deployment has the registry v2 schema. false: it predates it. Other errors propagate. */
async function subgraphHasV2(): Promise<boolean> {
  try {
    await query.getWatchers({ first: 1, includeSuspension: true });
    return true;
  } catch (error) {
    if (isSubgraphMissingSuspensionFields(error)) return false;
    throw error; // transient (network, 429, ...): retry later
  }
}
```

**No API key in the browser.** A key shipped to a browser is public. For a public web app run a small proxy that forwards GraphQL POSTs to the gateway and adds the `Authorization` header server side, then use `new EnergyQuery({ network, subgraphUrl: "/api/subgraph" })` and **omit `apiKey`**. A relative `subgraphUrl` works only where `fetch` has a base URL (a browser); in Node pass an absolute URL. The constructor refuses to send an `apiKey` over plain `http://` to a public host.

<a id="errors-from-energyquery"></a>

**Errors from `EnergyQuery`.** The constructor throws `ConfigurationError` (bad URL or key, see the note above). Requests throw a plain `Error` (not an `EnergySDKError`) with one of these messages: `Subgraph request failed (query: X) [CODE]: ...` (transport failure or the 30 s timeout; `error.code` is `ECONNREFUSED`, `ETIMEDOUT`, `ABORTED`, `UND_ERR_*`... when known), `Subgraph HTTP <status> error for query X: <statusText>` (for example 429; the status is in the message only, there is no `status` property), `Subgraph returned a non-JSON response ...`, `Subgraph query error (X): <GraphQL messages>`, `Subgraph returned empty data ...`. The key and URL are redacted from them on a best-effort basis and the raw transport/provider error is never attached as `cause` (the only `cause` the SDK sets is on `SubgraphSuspensionFieldsMissingError`, and it holds the SDK's own redacted query error). The opt-in suspension calls throw `SubgraphSuspensionFieldsMissingError` against a deployment without the fields. `getDailyEnergy` / `aggregateReadingsByDay` throw `ConfigurationError` for a bad time zone, date or number. **There is no built-in retry** for queries (the `retryCount` option of `tx` applies to transactions only): catch, wait and re-run.

### Init examples

```typescript
import { EnergySDK, Network } from "energy-attestation-sdk";

// --- Private key (scripts, IoT, backends) ---
// privateKey must be a string: validate the environment variable first.
const privateKey = process.env.PRIVATE_KEY;
if (!privateKey) throw new Error("Set PRIVATE_KEY");

// Simplest — everything auto-resolved (Amoy)
const amoySdk = await EnergySDK.fromPrivateKey({
  privateKey,
  network: Network.AMOY,
});

// Production — custom RPC to avoid rate limits
const celoSdk = await EnergySDK.fromPrivateKey({
  privateKey,
  network: Network.CELO,
  rpcUrl: "https://my-alchemy-endpoint.com",
});
```

```typescript
import { BrowserProvider } from "ethers";
import { EnergySDK, Network } from "energy-attestation-sdk";

// --- Browser wallet (MetaMask, WalletConnect, etc.) ---
const walletSigner = await new BrowserProvider(window.ethereum).getSigner();
const walletSdk = await EnergySDK.fromSigner({
  signer: walletSigner,
  network: Network.CELO,
});
```

---

## API Reference

### Modules

The SDK is organized into six modules, each accessible as a property on the SDK instance:

```typescript
sdk.watchers; //     WatcherModule    — create and manage watchers (organizations)
sdk.projects; //     ProjectModule    — create and manage energy projects
sdk.attesters; //    AttesterModule   — manage attester authorization
sdk.attestations; // AttestationModule — submit and correct energy readings
sdk.energyTypes; //  EnergyTypeModule — register and manage energy types (admin only)
sdk.read; //         ReadModule       — query on-chain state (view functions, no gas)
```

Every write method in the tables below also accepts an optional last argument, `options?: WriteOptions` (`{ onTransactionSent?, receiptTimeoutMs? }`), that overrides the SDK-level `tx` hooks for that call only ([details](#write-options)); it is left out of the signatures for brevity. `estimate*Gas` methods take none.

<a id="numeric-types"></a>

**Numeric types of ids (one rule, everywhere).**

| Where                                                                                                                                                                                                                  | Type                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ids **returned** by the SDK: `createWatcher().watcherId`, `createProject().projectId`, `read.getNextProjectId()`, `getWatcherProjects()`, `Project.watcherId`, `ProjectContext.watcherId`, `AttestationData.projectId` | `bigint`                                                                                                                                                                                                                                                                          |
| Ids **accepted** by `sdk.watchers`, `sdk.projects`, `sdk.attesters` and `sdk.read` (`watcherId`, `projectId`, `toWatcherId`)                                                                                           | `number \| bigint`                                                                                                                                                                                                                                                                |
| `AttestParams.projectId`, `ZeroPeriodParams.projectId` (`sdk.attestations`)                                                                                                                                            | `number` only: pass `Number(projectId)` for a returned bigint (safe below 2^53)                                                                                                                                                                                                   |
| Energy type ids: `createProject(..., energyType)`, `registerEnergyType(id, ...)`, `removeEnergyType(id)`, `isEnergyTypeRegistered(id)`, `getEnergyTypeName(id)`, `Project.energyType`                                  | `number` (0 to 255; the `EnergyType` enum values are numbers)                                                                                                                                                                                                                     |
| Timestamps in params (`fromTimestamp`)                                                                                                                                                                                 | `number \| bigint`; timestamps **read** from the chain are `bigint`                                                                                                                                                                                                               |
| `EnergyQuery` (subgraph): ids, timestamps, energies, block numbers and the id / timestamp / address filter values (`watcherId`, `projectId`, `fromTimestamp_gte`, `owner`, ...)                                        | `string`; `first` and `skip` are `number`, flags such as `registered` and `replaced` are `boolean`; only counters (`totalWatchers`, `totalProjects`, `totalAttestations`, `projectCount`, `attestationCount`) are `number`; `subgraphBlock` in the integrity report is a `number` |
| Small bounded values read from the chain: `AttestationData.readingCount` and `readingIntervalMinutes`, `getProjectType`, `getProjectEnergyType`, `ProjectContext.energyType`                                           | `number`                                                                                                                                                                                                                                                                          |
| Energies read from the chain (`getTotalGeneratedEnergy`, ...) and `readings`                                                                                                                                           | `bigint`                                                                                                                                                                                                                                                                          |

Additionally, the SDK exposes the underlying ethers.js objects for advanced use:

```typescript
sdk.address; //  The signer's wallet address (string)
sdk.signer; //   The ethers.js AbstractSigner instance
sdk.provider; // The ethers.js Provider instance
sdk.network; //  Resolved SDK network enum value
```

---

### `sdk.watchers`

| Method                                                     | Returns                       | Description                                              |
| ---------------------------------------------------------- | ----------------------------- | -------------------------------------------------------- |
| `createWatcher(name)`                                      | `{ watcherId, name, txHash }` | Register a new watcher (permissionless)                  |
| `transferWatcherOwnership(watcherId, newOwner)`            | `{ txHash }`                  | Step 1 (v2): propose a new owner. One-step on a v1 proxy |
| `acceptWatcherOwnership(watcherId)`                        | `{ txHash }`                  | Step 2 (v2): the proposed owner accepts                  |
| `suspendWatcher(watcherId, reason)`                        | `{ txHash }`                  | v2, registry owner only: suspend a watcher               |
| `unsuspendWatcher(watcherId)`                              | `{ txHash }`                  | v2, registry owner only: lift the suspension             |
| `estimateCreateWatcherGas(name)`                           | `bigint`                      | Estimate gas for `createWatcher`                         |
| `estimateTransferWatcherOwnershipGas(watcherId, newOwner)` | `bigint`                      | Estimate gas for `transferWatcherOwnership`              |
| `estimateAcceptWatcherOwnershipGas(watcherId)`             | `bigint`                      | Estimate gas for `acceptWatcherOwnership`                |
| `estimateSuspendWatcherGas(watcherId, reason)`             | `bigint`                      | Estimate gas for `suspendWatcher`                        |
| `estimateUnsuspendWatcherGas(watcherId)`                   | `bigint`                      | Estimate gas for `unsuspendWatcher`                      |

---

### `sdk.projects`

| Method                                                  | Returns                                   | Description                                                                                                                                                           |
| ------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createProject(watcherId, name, energyType)`            | `{ projectId, name, energyType, txHash }` | Register a project under a watcher                                                                                                                                    |
| `deregisterProject(projectId)`                          | `{ txHash }`                              | Deactivate a project (no new attestations allowed)                                                                                                                    |
| `proposeProjectTransfer(projectId, toWatcherId)`        | `{ txHash }`                              | v2, step 1 (source watcher owner): propose moving a project to another watcher; nothing moves yet                                                                     |
| `acceptProjectTransfer(projectId, expectedToWatcherId)` | `{ txHash }`                              | v2, step 2 (target watcher owner): accept the pending proposal naming `expectedToWatcherId`; review the project's attesters afterwards ([details](#project-transfer)) |
| `cancelProjectTransfer(projectId)`                      | `{ txHash }`                              | v2 (source watcher owner): withdraw a pending proposal                                                                                                                |
| `setProjectMetadataURI(projectId, uri)`                 | `{ txHash }`                              | Set/update IPFS or HTTPS metadata link                                                                                                                                |

---

### `sdk.attesters`

| Method                                       | Returns      | Description                                   |
| -------------------------------------------- | ------------ | --------------------------------------------- |
| `addAttester(projectId, attester)`           | `{ txHash }` | Authorize a wallet for a specific project     |
| `removeAttester(projectId, attester)`        | `{ txHash }` | Revoke project-level authorization            |
| `addAttesters(projectId, attesters[])`       | `{ txHash }` | Batch authorize multiple wallets              |
| `removeAttesters(projectId, attesters[])`    | `{ txHash }` | Batch revoke multiple wallets                 |
| `addWatcherAttester(watcherId, attester)`    | `{ txHash }` | Authorize across all projects under a watcher |
| `removeWatcherAttester(watcherId, attester)` | `{ txHash }` | Revoke watcher-wide authorization             |

---

### `sdk.energyTypes`

Admin-only operations for managing the energy type registry. The caller must be the current energy type admin (see `sdk.read.getEnergyTypeAdmin()`).

| Method                                        | Returns      | Description                                                        |
| --------------------------------------------- | ------------ | ------------------------------------------------------------------ |
| `registerEnergyType(id, name)`                | `{ txHash }` | Register a new energy type (id 1–255)                              |
| `removeEnergyType(id)`                        | `{ txHash }` | Deactivate an existing energy type                                 |
| `transferEnergyTypeAdmin(newAdmin)`           | `{ txHash }` | Step 1 (v2): propose a new admin. One-step on a v1 proxy           |
| `acceptEnergyTypeAdmin()`                     | `{ txHash }` | Step 2 (v2): the proposed admin accepts (call from its own signer) |
| `estimateAcceptEnergyTypeAdminGas()`          | `bigint`     | Estimate gas for `acceptEnergyTypeAdmin`                           |
| `estimateRegisterEnergyTypeGas(id, name)`     | `bigint`     | Estimate gas for `registerEnergyType`                              |
| `estimateRemoveEnergyTypeGas(id)`             | `bigint`     | Estimate gas for `removeEnergyType`                                |
| `estimateTransferEnergyTypeAdminGas(address)` | `bigint`     | Estimate gas for `transferEnergyTypeAdmin`                         |

> Energy type ID `0` is permanently reserved for consumer projects and cannot be registered. On registry v2, registering an id that is already registered reverts with `EnergyTypeAlreadyRegistered`: remove it first to rename it, and never reuse an id for a different energy source (existing projects keep the numeric id).

---

### `sdk.attestations`

| Method                         | Returns              | Description                                                       |
| ------------------------------ | -------------------- | ----------------------------------------------------------------- |
| `attest(params)`               | `{ uid, txHash }`    | Submit new energy readings for a project                          |
| `overwriteAttestation(params)` | `{ uid, txHash }`    | Replace a previous attestation (correction flow)                  |
| `attestBatch(params[])`        | `{ uids[], txHash }` | Submit multiple attestations in a single transaction              |
| `attestZeroPeriod(params)`     | `{ uid, txHash }`    | Record a zero-energy period; replaceable later with real readings |
| `revokeAttestation(uid)`       | `{ txHash }`         | Revoke an already replaced attestation (see "Revoking" below)     |

#### `AttestParams`

```typescript
import type { Interval } from "energy-attestation-sdk";

interface AttestParams {
  projectId: number; //                  The project to submit readings for (a JS number, not a bigint)
  readings: bigint[]; //                 Energy in Wh per interval (must be non-negative, at least one)
  readingIntervalMinutes: Interval | number; // Minutes between readings (e.g., Interval.Hourly or 60)
  fromTimestamp: number | bigint; //     Start of period (Unix seconds)
  method: string; //                     Free-form, non-empty label: "iot", "manual", "estimated", "downtime"...
  metadataURI?: string; //               Optional IPFS/HTTPS link to evidence
}
```

#### `OverwriteAttestParams`

Extends `AttestParams` with:

- `refUID: string` — the bytes32 UID of the attestation being replaced.

> The replacement must cover the **exact same time period** as the original (same `fromTimestamp` and derived `toTimestamp`).

#### `ZeroPeriodParams`

```typescript
import type { Interval } from "energy-attestation-sdk";

interface ZeroPeriodParams {
  projectId: number; //   The project to record the zero period for (a JS number, not a bigint)
  interval: Interval; //  Length of the period (e.g., Interval.Daily)
  method?: string; //     Defaults to "0 report" (DEFAULT_ZERO_PERIOD_METHOD)
  metadataURI?: string;
}
```

`fromTimestamp` is auto-fetched from the project's last attested timestamp. The replacement can use any interval combination that covers the same total duration — for example, a `Interval.Daily` zero period can later be replaced with 24 hourly readings.

> **Prerequisite:** The project must have at least one prior attestation. If `getProjectLastTimestamp()` returns `0` (no prior attestations), `attestZeroPeriod` throws a `ConfigurationError`. Submit a regular `attest()` call first to establish the chain.

#### `attestBatch` semantics

An empty array throws `ConfigurationError`; the SDK sets no maximum number of items (the practical limit is the block gas limit; use `estimateAttestBatchGas`).

`attestBatch` sends **one** EAS `multiAttest` transaction, so it is **all-or-nothing**: if the registry or resolver rejects any item (a suspended watcher, a non-sequential period, an unauthorized attester...), the whole transaction reverts and no item is recorded. The items are processed in the order of `paramsList`, and each one is validated against the registry state left by the previous ones. Several items for the **same project must therefore be chained in input order**: each `fromTimestamp` must equal the project's last attested timestamp, i.e. the previous item's end (`NonSequentialAttestation` otherwise; only the very first attestation of a project may start anywhere). The SDK does not reorder or chain them for you. A batch cannot contain replacements (it sends `refUID = 0`).

#### `BatchAttestResult`

```typescript
interface BatchAttestResult {
  uids: string[]; // EAS UIDs for each submitted attestation (order matches input params)
  txHash: string; // Transaction hash
}
```

#### Revoking an attestation

`revokeAttestation(uid)` sends the EAS `revoke` for one attestation UID. On the deployed schema its only working use is the **recovery step** of a replacement (revoking a UID the registry already marks as replaced); there is no way to invalidate a current attestation without a replacement. Once revoked, the EAS UID is marked as revoked on-chain.

> **Important:** the deployed `EnergyAttestationResolver` blocks revoking an attestation that is **still current** (it reverts with `DirectRevocationBlocked`) to preserve the sequential attestation chain; revoking one that the registry already marks as **replaced** is allowed. That is exactly how `overwriteAttestation` works: it first submits the replacement (after which the old UID is "replaced"), then revokes the old UID. So `revokeAttestation` on a current attestation always reverts on the deployed schema; use `overwriteAttestation` whenever you have corrected data to submit. Direct revocation of a current attestation is only possible on a schema without the blocking resolver. `revokeAttestation(uid)` of an already replaced UID is the retry step described under [Correcting a previous attestation](#correcting-a-previous-attestation).

```typescript
const { txHash } = await sdk.attestations.revokeAttestation(
  "0xabc...def", // EAS UID of the attestation to revoke
);
```

---

### `sdk.read`

All methods are **gas-free** view calls — they query on-chain state directly without sending transactions:

> For listing, filtering, pagination, time-series, and aggregated queries, use [`EnergyQuery`](#energyquery) instead.

**How `sdk.read` methods fail.** They are plain ethers calls and throw the **raw ethers error** (for example `CALL_EXCEPTION`, `TIMEOUT`, `SERVER_ERROR`), never wrapped in an SDK error and never retried (`retryCount` covers writes only). `getAttestationData(uid)` for a UID EAS does not know decodes an empty payload and throws a raw ethers decode error (`BUFFER_OVERRUN`), so catch it (or check `getAttestedPeriodUID(projectId, from, to)` when you know the period). `hasAttestationRecord` is **not** a guard: it is `false` for pre-v2 UIDs that EAS does know, and it throws on a v1 registry.

| Method                                          | Returns                  | Description                                                                                    |
| ----------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| `getWatcher(watcherId)`                         | `Watcher`                | Watcher metadata (owner, name, registered); an unknown id returns the zero struct              |
| `getProject(projectId)`                         | `Project`                | Project metadata (watcher, name, energy type); an unknown id returns the zero struct           |
| `isProjectRegistered(projectId)`                | `boolean`                | Whether a project is registered (`false` after `deregisterProject` or for an unknown id)       |
| `isWatcherRegistered(watcherId)`                | `boolean`                | Whether a watcher is registered (`false` for an unknown id)                                    |
| `getProjectLastTimestamp(projectId, blockTag?)` | `bigint`                 | Chain tip — where next attestation must start                                                  |
| `getTotalGeneratedEnergy(projectId, blockTag?)` | `bigint`                 | Cumulative Wh generated by a project                                                           |
| `getTotalConsumedEnergy(projectId, blockTag?)`  | `bigint`                 | Cumulative Wh consumed by a project                                                            |
| `getTotalGeneratedEnergyByWatcher(watcherId)`   | `bigint`                 | Cumulative Wh generated across all projects                                                    |
| `getTotalConsumedEnergyByWatcher(watcherId)`    | `bigint`                 | Cumulative Wh consumed across all projects                                                     |
| `getWatcherProjects(watcherId)`                 | `bigint[]`               | All project IDs under a watcher                                                                |
| `isProjectAttester(projectId, attester)`        | `boolean`                | Check project-level authorization                                                              |
| `isWatcherAttester(watcherId, attester)`        | `boolean`                | Check watcher-level authorization                                                              |
| `getProjectMetadataURI(projectId)`              | `string`                 | IPFS/HTTPS metadata link                                                                       |
| `getProjectEnergyType(projectId)`               | `number`                 | Energy type ID (0 = consumer, 1+ = generator)                                                  |
| `getReplacementUID(uid)`                        | `string`                 | Follow the replacement chain for audit                                                         |
| `getAttestedPeriodUID(projectId, from, to)`     | `string`                 | Look up which attestation covers a period                                                      |
| `getAttestedPeriodStartUID(projectId, from)`    | `string`                 | Look up attestation by start timestamp only                                                    |
| `getNextProjectId()`                            | `bigint`                 | Next project ID that will be assigned                                                          |
| `getNextWatcherId()`                            | `bigint`                 | Next watcher ID that will be assigned                                                          |
| `getProjectWatcherId(projectId)`                | `bigint`                 | Which watcher owns a project                                                                   |
| `getProjectType(projectId)`                     | `number`                 | Derived direction: `0` = generator, `1` = consumer (unknown project also `1`)                  |
| `isAuthorizedResolver(resolver)`                | `boolean`                | Check if an address is an authorized resolver                                                  |
| `isEnergyTypeRegistered(id)`                    | `boolean`                | Check if an energy type ID is registered                                                       |
| `getEnergyTypeName(id)`                         | `string`                 | Human-readable name for an energy type ID                                                      |
| `getEnergyTypeAdmin()`                          | `string`                 | Address of the energy type admin                                                               |
| `getWatcherProjectsWithDetails(watcherId)`      | `Project[]`              | All projects under a watcher with full metadata                                                |
| `getAttestationData(uid)`                       | `AttestationData`        | Fetch and decode attestation data by EAS UID                                                   |
| `getProjectStats(projectId)`                    | `ProjectStats`           | Project metadata + energy totals + last timestamp in one call                                  |
| `getWatcherStats(watcherId)`                    | `WatcherStats`           | Watcher metadata + generated and consumed totals in one call                                   |
| `isWatcherSuspended(watcherId, blockTag?)`      | `boolean`                | v2: whether the registry owner suspended the watcher                                           |
| `getPendingWatcherOwner(watcherId)`             | `string`                 | v2: proposed owner of a watcher (zero address if none)                                         |
| `getPendingEnergyTypeAdmin()`                   | `string`                 | v2: proposed energy type admin (zero address if none)                                          |
| `getAttestationRecord(uid)`                     | `AttestationRecord`      | v2: stored `{ toTimestamp, energyWh, exists }`; `exists: false` for unknown or pre-v2 UIDs     |
| `hasAttestationRecord(uid)`                     | `boolean`                | v2: whether the attestation has a registry record                                              |
| `getProjectContext(projectId)`                  | `ProjectContext`         | v2: `{ registered, watcherId, energyType }` in one call                                        |
| `getPendingProjectTransfer(projectId)`          | `PendingProjectTransfer` | v2: `{ toWatcherId, fromWatcherId, proposer }` of the pending project transfer (zeros if none) |
| `getOwner()`                                    | `string`                 | Current owner of the EnergyRegistry contract                                                   |
| `getPendingOwner()`                             | `string`                 | Pending owner during a 2-step ownership transfer (zero address if none)                        |

#### `Watcher` and `Project`

What `getWatcher` / `getProject` return. The registry does not revert for an id that does not exist: it returns the zero struct (`owner` the zero address, `registered: false`, `name: ""`, `watcherId: 0n`, `energyType: 0`). `registered` is the only liveness flag: a deregistered project keeps its data with `registered: false`.

```typescript
interface Watcher {
  owner: string; //       checksummed address (ethers)
  registered: boolean;
  name: string;
}

interface Project {
  watcherId: bigint;
  registered: boolean;
  energyType: number; //  0 = consumer, 1-255 = generator of that type (a `number`, see "Numeric types")
  name: string;
}
```

#### `AttestationData`

The decoded attestation data returned by `getAttestationData(uid)`:

```typescript
interface AttestationData {
  projectId: bigint;
  readingCount: number;
  readingIntervalMinutes: number;
  readings: bigint[]; //     Individual Wh readings
  fromTimestamp: bigint; //  Period start (Unix seconds)
  method: string; //         The label the attester sent, e.g. "iot"
  metadataURI: string; //    "" if not set
}
```

```typescript
// Fetch and decode an attestation directly from the chain
const data = await sdk.read.getAttestationData("0xabc...def");
console.log(data.projectId); // 1n
console.log(data.readings); // [1500n, 1800n, 2100n]
console.log(data.fromTimestamp); // 1700000000n
```

#### `ProjectStats`

```typescript
import type { Project } from "energy-attestation-sdk";

interface ProjectStats {
  project: Project; // Metadata (name, watcherId, energyType, registered)
  totalGenerated: bigint; // Cumulative Wh generated
  totalConsumed: bigint; // Cumulative Wh consumed
  lastTimestamp: bigint; // Chain tip — where next attestation must start
  metadataURI: string; // IPFS/HTTPS metadata link
}
```

#### `WatcherStats`

```typescript
import type { Watcher } from "energy-attestation-sdk";

interface WatcherStats {
  watcher: Watcher; // Metadata (owner, name, registered)
  totalGenerated: bigint; // Cumulative Wh generated across all projects
  totalConsumed: bigint; // Cumulative Wh consumed across all projects
}
```

---

### `EnergyQuery`

`EnergyQuery` is a **standalone class** — independent of `EnergySDK`, no private key required — for querying the indexed subgraph. All methods return typed entities and support filtering and pagination.

> BigInt fields (energy totals, timestamps, block numbers) are returned as `string` to avoid JavaScript precision loss. Convert with `BigInt(value)` when arithmetic is needed. Plain counters (`totalWatchers`, `totalProjects`, `totalAttestations`, `projectCount`, `attestationCount`) are `number`. Every field of every returned entity is listed under [Subgraph entity shapes](#subgraph-entity-shapes).

<a id="paging-limits"></a>

#### Paging limits and casing

- **Paged calls** (`getWatchers`, `getProjects`, `getAttestations`, `getActiveAttestations` and the `iterate*` helpers built on them): `first` defaults to `100`, `skip` to `0`. They ask the subgraph for `first + 1` rows to compute `hasMore`, and The Graph serves at most 1000 rows per request, so the **largest `first` is 999**: a larger value (or a negative or non-integer one) throws `ConfigurationError` before any request is sent. `first: 0` is accepted by the single-page getters (an empty page) but rejected by every `iterate*` helper, which need at least 1 to advance. The limit is fixed in the SDK (also against a self-hosted graph-node with a raised `GRAPH_GRAPHQL_MAX_FIRST`). `skip` is capped at 5000 by The Graph. To read everything use the `iterate*` helpers instead of one large page. **Past the 5000 `skip` cap** the `skip`-paged helpers (`iterateWatchers`, `iterateProjects`, `iterateAttestations`, `iterateDailySnapshots`, including `iterateDailySnapshots` without `projectId`) have no guard of their own: they keep requesting the next page and the generator throws whatever error the subgraph gateway answers (typically a `Subgraph query error (...)` about `skip`); the SDK code never stops early or truncates silently, but rows already yielded before the error are a partial result. Use instead: `iterateActiveAttestations` (keyset, no cap; the cap applies again if you pass a custom `orderBy` / `orderDirection`, which falls back to `skip`) for attestations; narrower filters for the rest, such as one `iterateDailySnapshots({ projectId })` per project or `dateFrom`/`dateTo` windows, `watcherId` / `energyTypeId` / `registered` filters on projects, and the on-chain id range: `1 .. sdk.read.getNextWatcherId() - 1` for watchers and `1 .. sdk.read.getNextProjectId() - 1` for projects (see the integrity monitor, item 11).
- **`getDailySnapshots`** returns a bare array of at most `first` rows (default **365**, maximum **1000**, no `hasMore`): a longer window is silently cut, and `first` above 1000 throws `ConfigurationError`. Use `iterateDailySnapshots` (same `first` default as page size; 1 to 999).
- **`getProjectAttesters` / `getWatcherAttesters`** return bare arrays with `first` default `100`, maximum **1000** (above it throws `ConfigurationError`) and `skip`; there is no `hasMore`, page with `skip` until a page is shorter than `first`.
- **Fixed limits inside single calls:** `getEnergyTypes()` asks for up to **256** energy type entities (ids are 1-255, since 0 is the consumer sentinel and never an entity; the extra row is a harmless margin, so it never truncates) and sorts them by numeric id (the subgraph's own `id` order is string order). It also returns types that were removed: check `registered` (a removed type stays with `registered: false` and keeps its totals); `getWatcher(id)` embeds at most 100 projects and 100 watcher attesters (use `getProjects({ watcherId })` and `getWatcherAttesters` for the full lists) and its `ownershipHistory`, like `getWatcherOwnershipHistory`, has no explicit limit, so The Graph's default (100) applies; `getWatcherSuspension` returns at most 100 episodes (oldest first) and sets `suspensionsTruncated`; this is a known limit: there is no paging option and no other method returns the rest.
- **Timeout:** every request has a fixed 30 s timeout; it is not configurable.
- **Casing and formats.** `getWatchers({ owner })` and `getAttestations({ attester })` lower-case the address for you. Everything else is sent as given, in particular `getAttestation(uid)`: the subgraph's ids are lowercase hex (as in every result), so pass a lowercase UID (`uid.toLowerCase()`). Addresses **returned** by `EnergyQuery` are the subgraph's lowercase hex; addresses returned by on-chain reads (`sdk.read`, `getOwner`, `getPendingWatcherOwner`...) are checksummed by ethers.
- `getWatchers({ suspended: true })` selects the suspension fields itself (it implies `includeSuspension`), so `includeSuspension: false` has no effect when `suspended` is given.

#### Protocol

| Method          | Returns                    | Description                                    |
| --------------- | -------------------------- | ---------------------------------------------- |
| `getProtocol()` | `SubgraphProtocol \| null` | Global stats: total watchers, projects, energy |

#### Energy Types

| Method             | Returns                | Description                                                                                    |
| ------------------ | ---------------------- | ---------------------------------------------------------------------------------------------- |
| `getEnergyTypes()` | `SubgraphEnergyType[]` | Every energy type entity with totals, numerically sorted; check `registered` for removed types |

#### Watchers

| Method                                  | Returns                                  | Description                                                                                                                                    |
| --------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `getWatcher(id)`                        | `SubgraphWatcherDetail \| null`          | Single watcher with projects, attesters, and ownership history                                                                                 |
| `getWatchers(filters?)`                 | `PageResult<SubgraphWatcher>`            | Paged watcher list with `items` and `hasMore`                                                                                                  |
| `iterateWatchers(filters?)`             | `AsyncGenerator<SubgraphWatcher>`        | Async iterator across all pages matching filters                                                                                               |
| `getWatcherOwnershipHistory(watcherId)` | `SubgraphWatcherOwnershipTransfer[]`     | Ownership transfer history, oldest first; no paging (The Graph's default of 100 rows applies, so a longer history is truncated)                |
| `getWatcherSuspension(watcherId)`       | `SubgraphWatcherSuspension \| null`      | v2 subgraph: `suspended`, reason, episodes (max 100, `suspensionsTruncated`), `pendingOwner`                                                   |
| `getPendingProjectTransfer(projectId)`  | `SubgraphProjectPendingTransfer \| null` | v2 subgraph: `pendingTransferTo`, `pendingTransferProposer`, the source `watcher` with its `owner`, and `stale` ([details](#project-transfer)) |

#### `WatcherFilters`

| Field               | Type                                                                                       | Default       |
| ------------------- | ------------------------------------------------------------------------------------------ | ------------- |
| `first`             | `number`                                                                                   | `100`         |
| `skip`              | `number`                                                                                   | `0`           |
| `orderBy`           | `"createdAt" \| "totalGeneratedWh" \| "totalConsumedWh" \| "projectCount"`                 | `"createdAt"` |
| `orderDirection`    | `"asc" \| "desc"`                                                                          | `"desc"`      |
| `registered`        | `boolean`                                                                                  | —             |
| `owner`             | `string`                                                                                   | —             |
| `suspended`         | `boolean` (v2 subgraph; implies `includeSuspension`)                                       | —             |
| `includeSuspension` | `boolean`: also select `suspended`, `suspendedReason`, `suspendedAt` (v2 subgraph, opt-in) | `false`       |

#### Projects

| Method                      | Returns                           | Description                                      |
| --------------------------- | --------------------------------- | ------------------------------------------------ |
| `getProject(id)`            | `SubgraphProject \| null`         | Single project with watcher and energy type info |
| `getProjects(filters?)`     | `PageResult<SubgraphProject>`     | Paged project list with `items` and `hasMore`    |
| `iterateProjects(filters?)` | `AsyncGenerator<SubgraphProject>` | Async iterator across all pages matching filters |

#### `ProjectFilters`

| Field                      | Type                                                                                                                                                                            | Default       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `first`                    | `number`                                                                                                                                                                        | `100`         |
| `skip`                     | `number`                                                                                                                                                                        | `0`           |
| `orderBy`                  | `"createdAt" \| "totalGeneratedWh" \| "totalConsumedWh" \| "attestationCount"`                                                                                                  | `"createdAt"` |
| `orderDirection`           | `"asc" \| "desc"`                                                                                                                                                               | `"desc"`      |
| `watcherId`                | `string`                                                                                                                                                                        | —             |
| `energyTypeId`             | `string` — `"0"` for consumers (the SDK sends it as `energyType: null`, since a consumer has no energy type entity), `"1"`–`"255"` for generators (1–13 are the built-in types) | —             |
| `registered`               | `boolean`                                                                                                                                                                       | —             |
| `includeWatcherSuspension` | `boolean`: also select `watcher.suspended` (v2 subgraph, opt-in)                                                                                                                | `false`       |

`getProject(id, { includeWatcherSuspension })` takes the same option.

#### Attestations

| Method                          | Returns                                     | Description                                       |
| ------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| `getAttestation(uid)`           | `SubgraphEnergyAttestation \| null`         | Single attestation by EAS UID (bytes32 hex)       |
| `getAttestations(filters?)`     | `PageResult<SubgraphEnergyAttestation>`     | Paged attestation list with `items` and `hasMore` |
| `iterateAttestations(filters?)` | `AsyncGenerator<SubgraphEnergyAttestation>` | Async iterator across all pages matching filters  |

#### `AttestationFilters`

| Field               | Type                                                                                                                                         | Default           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `first`             | `number`                                                                                                                                     | `100`             |
| `skip`              | `number`                                                                                                                                     | `0`               |
| `orderBy`           | `"fromTimestamp" \| "blockTimestamp" \| "energyWh"`                                                                                          | `"fromTimestamp"` |
| `orderDirection`    | `"asc" \| "desc"`                                                                                                                            | `"asc"`           |
| `projectId`         | `string`                                                                                                                                     | —                 |
| `projectIds`        | `string[]` — several projects in one query; ignored with `projectId`                                                                         | —                 |
| `attester`          | `string`                                                                                                                                     | —                 |
| `replaced`          | `boolean` — `false` returns only active attestations; omitted returns replaced and active (double counts when summed)                        | —                 |
| `fromTimestamp_gte` | `string` — Unix seconds                                                                                                                      | —                 |
| `fromTimestamp_lte` | `string` — Unix seconds                                                                                                                      | —                 |
| `toTimestamp_gte`   | `string` — Unix seconds                                                                                                                      | —                 |
| `toTimestamp_lte`   | `string` — Unix seconds                                                                                                                      | —                 |
| `energyTypeId`      | `string` — `"0"` for consumer (sent as `energyType: null`, see `ProjectFilters`), `"1"`–`"255"` for generators (1–13 are the built-in types) | —                 |

| Method                                    | Returns                                     | Description                                                              |
| ----------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ |
| `getActiveAttestations(filters?)`         | `PageResult<SubgraphEnergyAttestation>`     | Same as `getAttestations` with `replaced: false` forced                  |
| `iterateActiveAttestations(filters?)`     | `AsyncGenerator<SubgraphEnergyAttestation>` | Async iterator over active attestations                                  |
| `getDailyEnergy(projectId, options?)`     | `AggregateReadingsResult`                   | Local-day energy from active readings (`timeZone`, `dateFrom`, `dateTo`) |
| `checkProjectIntegrity(chain, projectId)` | `ProjectIntegrityReport`                    | Subgraph vs on-chain registry mismatches (`chain` = `sdk.read`)          |

`getNetworkConfig(network)` (exported) returns `{ eas, schemaRegistry, registry, schemaUID, defaultRpcUrl, subgraphUrl, chainId, gasStrategy }` (`registry`, `schemaUID` and `subgraphUrl` are `string | null` where not deployed); `CHAIN_IDS` maps each `Network` to its chain id. The EAS contract ABI is not exported by this package: use the ABI from `@ethereum-attestation-service/eas-contracts` (or your own minimal `getAttestation` / `revoke` fragments) for the manual EAS steps.

Helper signatures: `readingStartTimestamp(from, to, readingCount, index): bigint` (`from` / `to`: `bigint | number | string`), `timestampToDate(timestamp, timeZone = "UTC"): string` and `timestampToUtcDate(timestamp): string` (`YYYY-MM-DD` of the day containing a Unix-seconds timestamp), `localDayStart(date, timeZone = "UTC"): bigint` (Unix seconds of local midnight, DST-safe), `aggregateReadingsByDay(attestations, options?)` with `options?: { timeZone?: string; includeReplaced?: boolean; dayAssignment?: "start" | "midpoint" }` (type `AggregateReadingsOptions`; it has no `dateFrom` / `dateTo`, those exist only on `getDailyEnergy`). `DEFAULT_ZERO_PERIOD_METHOD` (`"0 report"`), `ATTESTATION_SCHEMA` and `ENERGY_TYPE_NAMES` are exported constants.

Standalone helpers (all exported from the package root): `aggregateReadingsByDay`, `evaluateProjectIntegrity`, `integrityAlerts`, `filterActiveAttestations`, `isActiveAttestation`, `readingStartTimestamp`, `timestampToDate`, `timestampToUtcDate`, `localDayStart`, `DAILY_SNAPSHOT_TIME_ZONE`, `isMissingFunctionRevert`, `isSubgraphMissingSuspensionFields`, `decodeRegistryEvent`, `decodeRevertData`.

#### Daily Snapshots

Days are **UTC** calendar days. See [Daily snapshots are UTC days](#daily-snapshots-are-utc-days-local-days-from-readings). Each row is **one project on one day**; without `projectId` you get the rows of every project (no pre-summed protocol row), include suspended watchers and are net of replacements: see [Suspension and global totals](#suspension-and-global-totals). `getDailySnapshots` returns an array (not a `PageResult`); `dateFrom` / `dateTo` are inclusive UTC dates; `iterateDailySnapshots` pages with `skip`.

| Method                           | Returns                                 | Description                                   |
| -------------------------------- | --------------------------------------- | --------------------------------------------- |
| `getDailySnapshots(filters)`     | `SubgraphDailySnapshot[]`               | Day-bucketed energy totals, useful for charts |
| `iterateDailySnapshots(filters)` | `AsyncGenerator<SubgraphDailySnapshot>` | Async iterator for large date ranges          |

#### `DailySnapshotFilters`

| Field            | Type                              | Default | Required |
| ---------------- | --------------------------------- | ------- | -------- |
| `projectId`      | `string` — omit for every project | —       | No       |
| `dateFrom`       | `string` (YYYY-MM-DD)             | —       | No       |
| `dateTo`         | `string` (YYYY-MM-DD)             | —       | No       |
| `first`          | `number`                          | `365`   | No       |
| `skip`           | `number`                          | `0`     | No       |
| `orderDirection` | `"asc" \| "desc"`                 | `"asc"` | No       |

#### Attesters

| Method                                     | Returns                     | Description                                                                                |
| ------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------ |
| `getProjectAttesters(projectId, filters?)` | `SubgraphProjectAttester[]` | Attesters authorized for a project; pass an array of ids for several projects in one query |
| `getWatcherAttesters(watcherId, filters?)` | `SubgraphWatcherAttester[]` | Attesters authorized at the watcher level                                                  |

Both accept an optional `AttesterFilters` with `{ first?, skip?, active? }`.

<a id="subgraph-entity-shapes"></a>

#### Subgraph entity shapes

Exactly what the SDK types expose (each declaration below is asserted strictly identical to the exported type by `npm run check:docs`: same fields, optionality and types; the comments inside are not checked). BigInt-like values are decimal `string`s; timestamps are Unix seconds as strings; `id` of a watcher or project is its numeric id as a string. A page is `PageResult<T>`.

```typescript
interface PageResult<T> {
  items: T[];
  hasMore: boolean;
}

interface SubgraphProtocol {
  totalWatchers: number; //     registrations: NOT affected by suspension
  totalProjects: number; //     registrations: NOT affected by suspension
  totalAttestations: number; // excludes suspended watchers
  totalGeneratedWh: string; //  excludes suspended watchers
  totalConsumedWh: string; //   excludes suspended watchers
  energyTypeAdmin: string; //   address
}

interface SubgraphEnergyType {
  id: string; //               energy type id as a string, e.g. "1" for solar_pv
  name: string;
  registered: boolean;
  totalGeneratedWh: string; // excludes suspended watchers
}

interface SubgraphWatcher {
  id: string;
  suspended?: boolean; //         only with includeSuspension / suspended filter (v2 deployments)
  suspendedReason?: string | null; // only with includeSuspension; null when not suspended
  suspendedAt?: string | null; //     only with includeSuspension; block timestamp; null when not suspended
  name: string;
  owner: string;
  registered: boolean;
  totalGeneratedWh: string; // keeps its value while suspended
  totalConsumedWh: string;
  projectCount: number;
  createdAt: string;
  createdAtBlock: string;
}

interface SubgraphProjectSummary {
  id: string;
  name: string;
  registered: boolean;
  totalGeneratedWh: string;
  totalConsumedWh: string;
  lastToTimestamp: string;
  metadataURI: string | null;
  attestationCount: number;
  energyType: { id: string; name: string } | null; // null = consumer
}

interface SubgraphWatcherAttesterSummary {
  id: string;
  attester: string;
  active: boolean;
  addedAt: string;
  addedAtBlock: string;
}

interface SubgraphOwnershipTransferSummary {
  id: string;
  previousOwner: string;
  newOwner: string;
  timestamp: string;
  blockNumber: string;
  txHash: string;
}

interface SubgraphWatcherDetail extends SubgraphWatcher {
  projects: SubgraphProjectSummary[];
  watcherAttesters: SubgraphWatcherAttesterSummary[];
  ownershipHistory: SubgraphOwnershipTransferSummary[];
}

interface SubgraphProject {
  id: string;
  name: string;
  registered: boolean;
  totalGeneratedWh: string;
  totalConsumedWh: string;
  lastToTimestamp: string; // end of the latest attestation period
  metadataURI: string | null;
  attestationCount: number;
  createdAt: string;
  createdAtBlock: string;
  watcher: { id: string; name: string; suspended?: boolean }; // suspended: only with includeWatcherSuspension
  energyType: { id: string; name: string } | null; // null = consumer
}

interface SubgraphEnergyAttestation {
  id: string; //            EAS attestation UID (bytes32 hex)
  fromTimestamp: string;
  toTimestamp: string; //   exclusive end
  energyWh: string; //      sum of readings
  attester: string;
  metadataURI: string | null;
  readings: string[]; //    Wh per interval; [] on deployments that did not decode a replacement's readings
  replaced: boolean; //     true once a later attestation replaced it (exclude it from sums)
  replacedBy: { id: string } | null;
  replaces: { id: string } | null;
  blockTimestamp: string;
  blockNumber: string;
  txHash: string;
  project: { id: string; name: string };
  energyType: { id: string; name: string } | null;
}

interface SubgraphDailySnapshot {
  id: string; //               "<projectId>-<YYYY-MM-DD>" (UTC day)
  date: string; //             YYYY-MM-DD, UTC
  timestamp: string; //        00:00 UTC of that day
  generatedWh: string;
  consumedWh: string;
  attestationCount: number; // active attestations touching that day
  project: { id: string; name: string };
}

interface SubgraphProjectAttester {
  id: string; // "<projectId>-<attesterAddress>"
  attester: string;
  active: boolean;
  addedAt: string;
  addedAtBlock: string;
  project: { id: string; name: string };
}

interface SubgraphWatcherAttester {
  id: string; // "<watcherId>-<attesterAddress>"
  attester: string;
  active: boolean;
  addedAt: string;
  addedAtBlock: string;
  watcher: { id: string; name: string };
}

interface SubgraphWatcherOwnershipTransfer {
  id: string; // "<txHash>-<logIndex>"; accepted transfers only
  previousOwner: string;
  newOwner: string;
  timestamp: string;
  blockNumber: string;
  txHash: string;
  watcher: { id: string; name: string };
}

interface SubgraphWatcherSuspensionEpisode {
  id: string; // "<txHash>-<logIndex>" of the WatcherSuspended event
  reason: string;
  suspendedAt: string;
  suspendedAtBlock: string;
  suspendedTxHash: string;
  unsuspendedAt: string | null; // null while the suspension is active
  unsuspendedAtBlock: string | null;
  unsuspendedTxHash: string | null;
}

interface SubgraphWatcherSuspension {
  id: string;
  suspended: boolean;
  suspendedReason: string | null;
  suspendedAt: string | null;
  pendingOwner: string | null; // proposal made by transferWatcherOwnership; null when none
  suspensions: SubgraphWatcherSuspensionEpisode[]; // oldest first, at most 100
  suspensionsTruncated: boolean; // true when there are more than 100 episodes
}

interface SubgraphProjectPendingTransfer {
  id: string; // projectId
  watcher: { id: string; name: string; owner: string }; // current (source) watcher
  pendingTransferTo: { id: string; name: string } | null; // null when nothing is pending
  pendingTransferProposer: string | null;
  stale: boolean; // pending, but the proposer no longer owns the source watcher (accept reverts);
  // false on a deregistered project, whose proposal can still never be accepted (ProjectNotRegistered)
}
```

CSV tip: export a `SubgraphEnergyAttestation` as one row per attestation (`id, project.id, fromTimestamp, toTimestamp, energyWh, attester, replaced`), and a `SubgraphDailySnapshot` as `date, project.id, generatedWh, consumedWh`; keep the BigInt-like columns as text to avoid spreadsheet rounding.

---

## Gas Estimation

Every write method has a corresponding `estimate*Gas` variant that performs a dry-run simulation and returns the estimated gas units as a `bigint` — **without sending a transaction**. This is useful for fee budgeting, preflight checks, or surfacing authorization errors before committing gas.

```typescript
// Estimate gas before attesting
const attestGas = await sdk.attestations.estimateAttestGas({
  projectId: 1,
  readings: [1500n, 1800n],
  readingIntervalMinutes: 60,
  fromTimestamp: 1700000000,
  method: "iot",
});
console.log(`Estimated gas: ${attestGas}`); // e.g. 120000n

// Estimate gas for a correction (`params` is an AttestParams, as above)
const overwriteGas = await sdk.attestations.estimateOverwriteAttestationGas({
  ...params,
  refUID: "0xabc...def",
});
```

Gas estimation methods apply the **same input validation** as their transaction counterparts and decode contract reverts into typed errors — so calling `estimateAttestGas` for an unauthorized attester throws a `ContractRevertError` with `errorName: "UnauthorizedAttester"`, the same as `attest` would.

### Available estimate methods

#### `sdk.watchers`

| Method                                                     | Estimates gas for               |
| ---------------------------------------------------------- | ------------------------------- |
| `estimateCreateWatcherGas(name)`                           | `createWatcher(name)`           |
| `estimateTransferWatcherOwnershipGas(watcherId, newOwner)` | `transferWatcherOwnership(...)` |
| `estimateAcceptWatcherOwnershipGas(watcherId)`             | `acceptWatcherOwnership(...)`   |
| `estimateSuspendWatcherGas(watcherId, reason)`             | `suspendWatcher(...)`           |
| `estimateUnsuspendWatcherGas(watcherId)`                   | `unsuspendWatcher(...)`         |

#### `sdk.attestations`

| Method                                    | Estimates gas for              |
| ----------------------------------------- | ------------------------------ |
| `estimateAttestGas(params)`               | `attest(params)`               |
| `estimateOverwriteAttestationGas(params)` | `overwriteAttestation(params)` |
| `estimateAttestBatchGas(params[])`        | `attestBatch(params[])`        |
| `estimateAttestZeroPeriodGas(params)`     | `attestZeroPeriod(params)`     |
| `estimateRevokeAttestationGas(uid)`       | `revokeAttestation(uid)`       |

#### `sdk.projects`

| Method                                                             | Estimates gas for                  |
| ------------------------------------------------------------------ | ---------------------------------- |
| `estimateCreateProjectGas(watcherId, name, type)`                  | `createProject(...)`               |
| `estimateDeregisterProjectGas(projectId)`                          | `deregisterProject(projectId)`     |
| `estimateProposeProjectTransferGas(projectId, toWatcherId)`        | `proposeProjectTransfer(...)`      |
| `estimateAcceptProjectTransferGas(projectId, expectedToWatcherId)` | `acceptProjectTransfer(...)`       |
| `estimateCancelProjectTransferGas(projectId)`                      | `cancelProjectTransfer(projectId)` |
| `estimateSetProjectMetadataURIGas(projectId, uri)`                 | `setProjectMetadataURI(...)`       |

#### `sdk.attesters`

| Method                                                  | Estimates gas for            |
| ------------------------------------------------------- | ---------------------------- |
| `estimateAddAttesterGas(projectId, attester)`           | `addAttester(...)`           |
| `estimateRemoveAttesterGas(projectId, attester)`        | `removeAttester(...)`        |
| `estimateAddAttestersGas(projectId, attesters[])`       | `addAttesters(...)`          |
| `estimateRemoveAttestersGas(projectId, attesters[])`    | `removeAttesters(...)`       |
| `estimateAddWatcherAttesterGas(watcherId, attester)`    | `addWatcherAttester(...)`    |
| `estimateRemoveWatcherAttesterGas(watcherId, attester)` | `removeWatcherAttester(...)` |

#### `sdk.energyTypes`

| Method                                        | Estimates gas for              |
| --------------------------------------------- | ------------------------------ |
| `estimateRegisterEnergyTypeGas(id, name)`     | `registerEnergyType(...)`      |
| `estimateRemoveEnergyTypeGas(id)`             | `removeEnergyType(id)`         |
| `estimateTransferEnergyTypeAdminGas(address)` | `transferEnergyTypeAdmin(...)` |
| `estimateAcceptEnergyTypeAdminGas()`          | `acceptEnergyTypeAdmin()`      |

---

## Error Handling

The SDK decodes on-chain revert reasons into typed errors. Contract errors from both the **resolver** (validation layer) and the **registry** (state layer) are automatically identified and surfaced:

```typescript
import { ContractRevertError, ConfigurationError, ContractErrorCode } from "energy-attestation-sdk";

try {
  await sdk.attestations.attest(params);
} catch (error) {
  if (error instanceof ContractRevertError) {
    console.error(`Contract error: ${error.errorName}`);
    console.error(`Source: ${error.source}`); // "resolver" | "registry" | "unknown"
    console.error(`Args: ${JSON.stringify(error.errorArgs)}`);
    console.error(`Raw data: ${error.rawData}`);
  }
}
```

### `ContractErrorCode`

Use `ContractErrorCode` for safe, refactor-proof error matching instead of comparing raw strings:

```typescript
import { ContractRevertError, ContractErrorCode } from "energy-attestation-sdk";

try {
  await sdk.attestations.attest(params);
} catch (error) {
  if (error instanceof ContractRevertError) {
    switch (error.errorName) {
      case ContractErrorCode.ProjectNotRegistered:
        console.error("Project does not exist or was deregistered");
        break;
      case ContractErrorCode.NonSequentialAttestation:
        console.error("Gap in attestation sequence — fromTimestamp must follow last attestation");
        break;
      case ContractErrorCode.UnauthorizedAttester:
        console.error("This wallet is not authorized to attest for this project");
        break;
      case ContractErrorCode.PeriodAlreadyAttested:
        console.error("This time period already has an attestation — use overwriteAttestation");
        break;
    }
  }
}
```

### `ContractRevertError.description`

For the 14 registry v2 errors (all of them have a description: `WatcherIsSuspended`, `WatcherNotSuspended`, `UnauthorizedPendingWatcherOwner`, `UnauthorizedPendingEnergyTypeAdmin`, `ZeroAddress`, `EnergyTypeAlreadyRegistered`, `EnergyValueTooLarge`, `InvalidPeriod`, `ZeroAttestationUid`, `AttestationRecordExists`, `ReplacementUidEqualsOld`, `NoPendingProjectTransfer`, `StaleProjectTransfer`, `ProposalTargetMismatch`) `error.description` carries a plain-language explanation; it is `undefined` for every other error. `error.message` is unchanged (`Contract reverted: <name> (source: <source>)`). `describeContractError(name, args)` returns the same text.

### Error types

| Error                 | When                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `ConfigurationError`  | Invalid SDK config or method params (caught **before** sending tx)                                              |
| `ContractRevertError` | On-chain revert with decoded error name, args, and source contract                                              |
| `TransactionError`    | Transaction failure without decodable revert data (has `txHash`, the last hash the SDK received, if any)        |
| `ReceiptTimeoutError` | Subclass of `TransactionError`: `tx.receiptTimeoutMs` elapsed; `txHash` set, the transaction may still be mined |

All of them extend `EnergySDKError`. `ContractRevertError` has `errorName: string` (a `ContractErrorCode` value, or `"UnknownError"` when the data matches neither ABI), `errorArgs: Record<string, unknown>` (bigints already converted to decimal strings), `rawData: string`, `source: "resolver" | "registry" | "unknown"` (the first ABI that matched the selector, not proof of which contract reverted), `matchedSources` (`[source]` on errors thrown by write methods; only `decodeRevertData` lists every ABI that matched) and `description: string | undefined`. `errorName` is `"Error"` or `"Panic"` only from `decodeRevertData`; write methods report those two as `"UnknownError"`. `TransactionError` has `originalError: unknown` (the error ethers raised) and its message; `ReceiptTimeoutError` adds `timeoutMs`. Query failures from `EnergyQuery` are plain `Error`s, see [Errors from `EnergyQuery`](#errors-from-energyquery).

#### `ConfigurationError` conditions

`ConfigurationError` is thrown before any transaction is sent. Common triggers:

| Scenario                                                                                                       | Method(s)                                                                                                         | Message                                           |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Invalid Ethereum address passed as `attester`                                                                  | `addAttester`, `removeAttester`, `addAttesters`, `removeAttesters`, `addWatcherAttester`, `removeWatcherAttester` | "Invalid address: ..."                            |
| Malformed `newOwner` address (the zero address is well-formed: it reaches the chain and reverts `ZeroAddress`) | `transferWatcherOwnership`                                                                                        | "newOwner must be a valid Ethereum address"       |
| `fromSigner` called with a signer that has no attached provider                                                | `EnergySDK.fromSigner`                                                                                            | "Signer must have an attached provider"           |
| `fromSigner` signer's chain ID doesn't match the configured `network`                                          | `EnergySDK.fromSigner`                                                                                            | "Signer chain ID ... does not match expected ..." |
| `attestZeroPeriod` called when the project has no prior attestation (chain tip is 0)                           | `attestZeroPeriod`, `estimateAttestZeroPeriodGas`                                                                 | "No prior attestation found for project ..."      |
| `overwriteAttestation` `refUID` doesn't exist on-chain                                                         | `overwriteAttestation`, `estimateOverwriteAttestationGas`                                                         | "Original attestation not found: ..."             |
| `overwriteAttestation` original was already replaced                                                           | `overwriteAttestation`, `estimateOverwriteAttestationGas`                                                         | "Original attestation has already been replaced"  |
| `overwriteAttestation` replacement period doesn't match original                                               | `overwriteAttestation`, `estimateOverwriteAttestationGas`                                                         | "Period mismatch: ..."                            |
| Any value in `readings` is negative                                                                            | `attest`, `overwriteAttestation`, `attestBatch`, and their `estimate*` variants                                   | "readings[N] is negative ..."                     |
| Computed `toTimestamp` would overflow `uint64` (`fromTimestamp + count × interval × 60 > uint64 max`)          | `attest`, `overwriteAttestation`, `attestBatch`, and their `estimate*` variants                                   | "computed toTimestamp (...) exceeds uint64 max"   |

### Common contract errors

| Error                                                                                  | Source              | Meaning                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `UnauthorizedAttester`                                                                 | Resolver            | Wallet is not whitelisted for this project                                                                                                                   |
| `ProjectNotRegistered`                                                                 | Both                | Project ID doesn't exist or was deregistered                                                                                                                 |
| `NonSequentialAttestation`                                                             | Registry            | `fromTimestamp` doesn't match the previous `toTimestamp`                                                                                                     |
| `PeriodAlreadyAttested`                                                                | Registry            | This exact time period already has an attestation                                                                                                            |
| `PeriodStartAlreadyAttested`                                                           | Registry            | An attestation already starts at this `fromTimestamp`                                                                                                        |
| `InvalidReadingsLength`                                                                | Resolver            | `readings.length` doesn't match `readingCount`                                                                                                               |
| `InvalidReadingCount`                                                                  | Resolver            | Reading count is zero                                                                                                                                        |
| `InvalidReadingInterval`                                                               | Resolver            | `readingIntervalMinutes` is zero                                                                                                                             |
| `InvalidMethod`                                                                        | Resolver            | Empty method string                                                                                                                                          |
| `InvalidTimestamps`                                                                    | Resolver            | Derived `toTimestamp` is not after `fromTimestamp`                                                                                                           |
| `ReplacementPeriodMismatch`                                                            | Both                | Replacement attestation covers a different period than original                                                                                              |
| `ReplacementProjectMismatch`                                                           | Resolver            | Replacement references an attestation from a different project                                                                                               |
| `AttestationAlreadyReplaced`                                                           | Registry            | The referenced attestation was already replaced once                                                                                                         |
| `AttestationNotFound`                                                                  | Registry            | The referenced `refUID` does not exist on-chain                                                                                                              |
| `DirectRevocationBlocked`                                                              | Resolver / Registry | Revoking an attestation that is still current is blocked; use `overwriteAttestation` (revoking an already replaced one is allowed)                           |
| `WatcherNotRegistered`                                                                 | Registry            | Watcher ID doesn't exist                                                                                                                                     |
| `UnauthorizedWatcherOwner`                                                             | Registry            | Caller is not the watcher's owner                                                                                                                            |
| `AttesterAlreadyAuthorized`                                                            | Registry            | Attester is already whitelisted for this project                                                                                                             |
| `AttesterNotAuthorized`                                                                | Registry            | Attester is not whitelisted; cannot remove a wallet that isn't added                                                                                         |
| `EmptyAttesterArray`                                                                   | Registry            | Batch add/remove called with an empty array                                                                                                                  |
| `EnergyTypeNotRegistered`                                                              | Registry            | `removeEnergyType` of an id that is not registered                                                                                                           |
| `InvalidEnergyType`                                                                    | Registry            | `registerProject` with an unregistered type, or `registerEnergyType(0)` (v2)                                                                                 |
| `UnauthorizedResolver`                                                                 | Registry            | Caller is not an authorized resolver (registry-level guard)                                                                                                  |
| `UnauthorizedEnergyTypeAdmin`                                                          | Registry            | Caller is not the energy type admin                                                                                                                          |
| `OwnableUnauthorizedAccount`                                                           | Registry            | Caller is not the contract owner (e.g. `upgradeToAndCall`, `suspendWatcher`)                                                                                 |
| `OwnableInvalidOwner`                                                                  | Registry            | Ownership proposed to an invalid (zero) address                                                                                                              |
| `InvalidInitialization`, `UUPSUnauthorizedCallContext`, `ERC1967InvalidImplementation` | Registry            | UUPS proxy / initializer guards; only seen when upgrading or calling the implementation directly                                                             |
| `WatcherIsSuspended`                                                                   | Registry            | v2: the watcher is suspended (new attestation, `createProject`, `proposeProjectTransfer` / `acceptProjectTransfer`; or `suspendWatcher` twice)               |
| `WatcherNotSuspended`                                                                  | Registry            | v2: `unsuspendWatcher` on a watcher that is not suspended                                                                                                    |
| `UnauthorizedPendingWatcherOwner`                                                      | Registry            | v2: `acceptWatcherOwnership` by an address that was not proposed                                                                                             |
| `UnauthorizedPendingEnergyTypeAdmin`                                                   | Registry            | v2: `acceptEnergyTypeAdmin` by an address that was not proposed                                                                                              |
| `ZeroAddress`                                                                          | Registry            | v2: a transfer proposal to the zero address                                                                                                                  |
| `EnergyTypeAlreadyRegistered`                                                          | Registry            | v2: `registerEnergyType` of an id that is already registered                                                                                                 |
| `EnergyValueTooLarge`                                                                  | Registry            | v2: an attestation total above `uint192` max (registry guard)                                                                                                |
| `InvalidPeriod`                                                                        | Registry            | v2: `toTimestamp <= fromTimestamp` reached the registry (the resolver normally rejects it first with `InvalidTimestamps`)                                    |
| `ZeroAttestationUid`, `AttestationRecordExists`, `ReplacementUidEqualsOld`             | Registry            | v2: write guards against a non-standard resolver; the deployed resolver cannot trigger them                                                                  |
| `NoPendingProjectTransfer`                                                             | Registry            | v2: `acceptProjectTransfer` / `cancelProjectTransfer` without a pending proposal (cancel: also an unknown project)                                           |
| `ProposalTargetMismatch`                                                               | Registry            | v2: `acceptProjectTransfer` whose `expectedToWatcherId` is not the pending proposal's target (args `projectId`, `expectedToWatcherId`, `pendingToWatcherId`) |
| `StaleProjectTransfer`                                                                 | Registry            | v2: `acceptProjectTransfer` after the project left the proposal's source watcher or that watcher's owner is no longer the proposer                           |
| `InsufficientValue`                                                                    | Resolver            | Resolver requires ETH payment but none was sent                                                                                                              |
| `InvalidEAS`                                                                           | Resolver            | Invalid EAS address passed to resolver constructor                                                                                                           |
| `InvalidLength`                                                                        | Resolver            | Encoded attestation data has wrong length                                                                                                                    |
| `AccessDenied`                                                                         | Resolver            | Resolver access control check failed                                                                                                                         |
| `EnforcedPause`, `ExpectedPause`                                                       | Resolver            | Resolver is paused (attestations temporarily blocked) / a pause-only action was attempted while not paused                                                   |
| `NotPayable`                                                                           | Resolver            | ETH was sent with an attestation; the resolver does not accept value                                                                                         |
| `TimestampOverflow`                                                                    | Resolver            | Timestamp arithmetic overflowed `uint64`                                                                                                                     |

---

## Energy Types

Projects are classified by their energy source at registration. This classification is **permanent** and determines how readings are accumulated:

- **Consumer** (`energyType = 0`) — readings flow into the **consumed** accumulator
- **Generator** (`energyType = 1–255`; ids 1–13 are the built-in types listed below) — readings flow into the **generated** accumulator

```typescript
import { EnergyType } from "energy-attestation-sdk";

// Consumer
EnergyType.CONSUMER; //  0 — grid import, operational load

// Generators
EnergyType.SOLAR_PV; //  1
EnergyType.WIND_ONSHORE; //  2
EnergyType.WIND_OFFSHORE; //  3
EnergyType.HYDRO; //  4
EnergyType.BIOMASS; //  5
EnergyType.GEOTHERMAL; //  6
EnergyType.OCEAN_TIDAL; //  7
EnergyType.NUCLEAR; //  8
EnergyType.NATURAL_GAS; //  9
EnergyType.COAL; // 10
EnergyType.OIL; // 11
EnergyType.STORAGE_DISCHARGE; // 12
EnergyType.HYDROGEN_FUEL_CELL; // 13
```

> New energy types can be added on-chain by the energy type admin without redeploying contracts.

### Interval presets

You can use the exported `Interval` enum to avoid minute-conversion mistakes:

```typescript
import { Interval } from "energy-attestation-sdk";

Interval.Hourly; // 60
Interval.FourHours; // 240
Interval.EightHours; // 480
Interval.TwelveHours; // 720
Interval.Daily; // 1440
Interval.Weekly; // 10080
Interval.Biweekly; // 20160
Interval.FourWeeks; // 40320
```

`readingIntervalMinutes` still accepts custom minute values when needed.

---

## Utilities

The SDK exports low-level helpers for advanced use cases such as custom integrations, off-chain verification, or building your own transaction flow:

```typescript
import {
  CHAIN_IDS, //             EVM chain IDs for all supported networks
  Network,
  computeToTimestamp, //    Derive toTimestamp from from + count * interval
  sumReadings, //           Sum a bigint[] of readings into total Wh
  // Also exported: encodeAttestationData / decodeAttestationData (ABI-encode attestation params
  // into bytes and back), ATTESTATION_SCHEMA (the EAS schema string), ENERGY_TYPE_NAMES (energy
  // type ids to names), ENERGY_REGISTRY_ABI, ENERGY_ATTESTATION_RESOLVER_ABI.
} from "energy-attestation-sdk";

// Example: compute the end timestamp of a 24-hour hourly report
const toTimestamp = computeToTimestamp(1700000000, 24, 60);
// => 1700086400 (1700000000 + 24 * 60 * 60)

// Example: sum readings to get total energy
const total = sumReadings([1500n, 1800n, 2100n, 1900n]);
// => 7300n Wh

// Example: switch MetaMask to the correct network before signing
await window.ethereum.request({
  method: "wallet_switchEthereumChain",
  params: [{ chainId: "0x" + CHAIN_IDS[Network.CELO].toString(16) }],
});
```

---

## Architecture

The SDK exposes two independent entry points:

```
┌─────────────────────────────────────────────────────────────┐
│                        EnergySDK                            │
│              (private key or ethers signer)                 │
│                                                             │
│  sdk.attestations.attest()                                  │
│       │                                                     │
│       ▼                                                     │
│  ABI-encode data ──► EAS.attest() ──► on-chain tx           │
│                                                             │
│  sdk.watchers / sdk.projects / sdk.attesters                │
│       │                                                     │
│       ▼                                                     │
│  EnergyRegistry.method() ──► on-chain tx                    │
│                                                             │
│  sdk.read.*                                                 │
│       │                                                     │
│       ▼                                                     │
│  EnergyRegistry.view() ──► no gas, read-only                │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                       EnergyQuery                           │
│                (no private key required)                    │
│                                                             │
│  query.getAttestations() / getProjects() / getDailySnapshots│
│       │                                                     │
│       ▼                                                     │
│  GraphQL ──► The Graph subgraph ──► indexed on-chain data   │
└─────────────────────────────────────────────────────────────┘
```

**On-chain contracts:**

- **EnergyRegistry** — Permanent state contract deployed behind a UUPS proxy (SDK 1.3.0 targets implementation v2; see [Compatibility](#compatibility)). The **proxy address never changes** — always use the proxy address as `registryAddress` in SDK config. Stores watchers, projects, attester whitelists, and cumulative energy totals. Persists across both resolver and registry implementation upgrades.
- **EnergyAttestationResolver** — EAS resolver that validates attestation data (readings, timestamps, authorization) and delegates state writes to the registry. Stateless and replaceable without data migration.

**Key design decisions:**

- Attestations are submitted through EAS's `attest()` function, which triggers the resolver's `onAttest` hook for validation before data is recorded.
- **Direct revocation of a current attestation is blocked** (`DirectRevocationBlocked`) to preserve the sequential attestation chain. Corrections are always done via the replacement mechanism (`overwriteAttestation`); revoking an already replaced attestation is allowed and is how that mechanism's second transaction works.
- The resolver can be upgraded independently — just deploy a new one, authorize it on the registry, and pause the old one. No data migration needed.
- `EnergyQuery` is fully independent — frontends, dashboards, and analytics tools can query indexed data without a wallet or RPC connection.

---

## Security

Report vulnerabilities privately, never in a public issue: see [SECURITY.md](SECURITY.md).

---

## License

MIT
