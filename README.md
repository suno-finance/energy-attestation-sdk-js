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
- [Compatibility (SDK 1.4.0 and registry v2)](#compatibility)
- [Quick Start](#quick-start)
- [Usage Examples](#usage-examples)
  - [Sequential attestations (IoT device loop)](#sequential-attestations-iot-device-loop)
  - [Correcting a previous attestation](#correcting-a-previous-attestation)
  - [Querying project state](#querying-project-state)
  - [Managing attesters](#managing-attesters)
  - [Querying indexed data (EnergyQuery)](#querying-indexed-data-energyquery)
  - [Registry v2: two-step ownership, suspension, attestation records](#registry-v2-two-step-ownership-suspension-attestation-records)
- [Registry v2 coverage (fit check)](#registry-v2-coverage-fit-check)
- [Configuration](#configuration)
  - [PrivateKeySDKConfig](#privatekeysdkconfig)
  - [SignerSDKConfig](#signersdkconfig)
  - [Transaction Fee Policy](#transaction-fee-policy)
  - [EnergyQueryConfig](#energyqueryconfig)
  - [Supported Networks](#supported-networks)
- [API Reference](#api-reference)
  - [Modules overview](#modules)
  - [sdk.watchers](#sdkwatchers)
  - [sdk.projects](#sdkprojects)
  - [sdk.attesters](#sdkattesters)
  - [sdk.attestations](#sdkattestations)
  - [sdk.read](#sdkread)
  - [EnergyQuery](#energyquery)
- [Gas Estimation](#gas-estimation)
- [Error Handling](#error-handling)
  - [Error types](#error-types)
  - [ConfigurationError conditions](#configurationerror-conditions)
  - [Common contract errors](#common-contract-errors)
- [Energy Types](#energy-types)
- [Utilities](#utilities)
- [Architecture](#architecture)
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

| Field                    | Type        | Description                                                 |
| ------------------------ | ----------- | ----------------------------------------------------------- |
| `projectId`              | `uint64`    | The project these readings belong to                        |
| `readings`               | `uint256[]` | Energy per interval in **watt-hours** (Wh, not kWh)         |
| `readingIntervalMinutes` | `uint32`    | Minutes between each reading (e.g., `Interval.Hourly` = 60) |
| `fromTimestamp`          | `uint64`    | Start of the reporting period (Unix seconds)                |
| `method`                 | `string`    | How data was collected: `"iot"`, `"manual"`, `"estimated"`  |
| `metadataURI`            | `string`    | Optional IPFS/HTTPS link to supporting evidence             |

> **Note:** The `toTimestamp` is derived on-chain: `fromTimestamp + readings.length * readingIntervalMinutes * 60`.
>
> Energy is always expressed in **watt-hours (Wh)** as `uint256` to avoid floating-point precision issues on-chain.

---

## Installation

```bash
npm install energy-attestation-sdk ethers
```

> **Requirements:** Node.js >= 18, ethers.js v6

<a id="compatibility"></a>

### Compatibility

| SDK version     | Registry implementation behind the proxy                                         | Status                                                                                                                                                                                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1.4.0**       | **v2** (`feat/registry-v2`, see the core repo's `docs/UPGRADE-v2.md`)            | Full: every non-owner-only v2 function, every event and every error is exposed                                                                                                                                                                                                                        |
| 1.4.0           | v1 (the implementation deployed on Polygon, Celo and Amoy before the v2 upgrade) | Everything that existed in 1.3.0 works. The v2-only calls fail (table below). Nethermind-style nodes that answer a missing function with "VM execution error." and data "revert" make `checkProjectIntegrity` throw instead of reporting `watcherSuspended: undefined` (fails in the safe direction). |
| 1.3.x and older | v2                                                                               | Reads, `attest`, `overwriteAttestation` keep working, but `transferWatcherOwnership` / `transferEnergyTypeAdmin` only **propose** (no accept helper), the new errors decode as `UnknownError`, and their ABI still lists `EnergyRevoked`, which is never emitted                                      |

The registry **proxy address never changes** across the upgrade (Polygon and Celo `0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1`, Amoy `0x059D4655941204cf6aaC1cF578Aa9dc5D3ed6B39`); neither does the resolver or the schema UID. The SDK needs **no configuration change** for the upgrade: update the package to 1.4.0.

What happens on a **v1** proxy (before the owner runs `upgradeToAndCall`):

| SDK call                                                                                                                                                  | Behavior on v1                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `attest`, `overwriteAttestation`, `attestBatch`, `attestZeroPeriod`, every other 1.3.0 method                                                             | Unchanged                                                                                                                |
| `sdk.read.isWatcherSuspended`, `getPendingWatcherOwner`, `getPendingEnergyTypeAdmin`, `getAttestationRecord`, `hasAttestationRecord`, `getProjectContext` | Throw (ethers `CALL_EXCEPTION`, no revert data: the function does not exist)                                             |
| `acceptWatcherOwnership`, `acceptEnergyTypeAdmin`, `suspendWatcher`, `unsuspendWatcher`                                                                   | Revert without data (function missing); the SDK surfaces an `UnknownError` `ContractRevertError` or a `TransactionError` |
| `transferWatcherOwnership`, `transferEnergyTypeAdmin`                                                                                                     | **One-step** transfer (the role moves immediately). On v2 the same call only proposes                                    |
| `EnergyQuery.checkProjectIntegrity`                                                                                                                       | Works; `report.watcherSuspended` is `undefined`                                                                          |
| `EnergyQuery.getWatcherSuspension`                                                                                                                        | Needs a subgraph deployment with v2 support, independent of the registry version                                         |

To detect the version at runtime: call `sdk.read.isWatcherSuspended(1)`; it resolves on v2. On v1 it throws a `CALL_EXCEPTION`, but ethers v6 raises the same code for every RPC failure (rate limit, timeout, internal error, missing trie node), so use the exported classifier `isMissingFunctionRevert(error)`: it returns `true` only when the node's own error text (`error.info.error.message`) contains "revert" (geth: "execution reverted") or the revert data is exactly `"0x"` (anvil, hardhat), and not for recognised pruned-state errors (limit: if a node paired a pruned-state message with data `0x`, ethers drops the node text and it would be read as v1; no major client is known to do this). Everything else means "unknown", not "v1". `checkProjectIntegrity` applies the same rule.

### Graph API key

`EnergyQuery` queries the Energy Attestation subgraphs hosted on [The Graph](https://thegraph.com). Querying requires a **free API key** from The Graph Studio:

1. Go to [thegraph.com/studio](https://thegraph.com/studio) and sign in
2. Navigate to **API Keys** → **Create API key**
3. Pass it to `EnergyQuery` via the `apiKey` option

The subgraphs are deployed and maintained by the Energy Attestation Service — you only need your own key, not your own subgraph.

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
  projectId: Number(projectId),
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

// Connect to the user's browser wallet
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
// Replace the daily zero with 24 hourly real readings
const lastTimestamp = await sdk.read.getProjectLastTimestamp(1);

await sdk.attestations.overwriteAttestation({
  projectId: 1,
  readings: [1500n, 1800n, 2100n /* ...21 more hourly readings */],
  readingIntervalMinutes: Interval.Hourly,
  fromTimestamp: Number(lastTimestamp) - Interval.Daily * 60, // start of the zero period
  method: "iot",
  refUID: uid,
});
```

### Correcting a previous attestation

If readings were wrong, submit a **replacement**. This is a **two-transaction flow** handled automatically by the SDK — first the replacement attestation is submitted (the resolver's `onAttest` hook detects the non-zero `refUID`, validates the period is identical, and records the replacement atomically), then the old attestation is revoked on EAS so it appears as revoked on EAS explorer. The original attestation is marked as replaced on-chain; totals are updated in the same first transaction.

```typescript
const { uid: newUid } = await sdk.attestations.overwriteAttestation({
  projectId: 1,
  readings: [2800n], // Corrected readings
  readingIntervalMinutes: Interval.Hourly,
  fromTimestamp: 1700000000, // Must match original period exactly
  method: "manual",
  metadataURI: "ipfs://Qm...", // Link to correction justification
  refUID: "0xabc...def", // UID of the attestation being replaced
});
```

> **Important:** The replacement must cover the **exact same time period** (same `fromTimestamp` and derived `toTimestamp`). Only the readings, method, and metadata can change.

The SDK pre-validates the project, the period match and the "already replaced" state by fetching the original attestation before sending the transaction, surfacing mismatches as a `ConfigurationError` without spending gas. The resolver enforces the same rules on-chain as a final guarantee.

### Querying project state

All read methods are **gas-free** view calls:

```typescript
// Project info
const project = await sdk.read.getProject(projectId);
console.log(`${project.name} — type: ${project.energyType}, active: ${project.registered}`);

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

// Global protocol stats
const protocol = await query.getProtocol();
console.log(`Total projects: ${protocol.totalProjects}`);
console.log(`Total generated: ${protocol.totalGeneratedWh} Wh`);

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

// All active attestations for a project within a time range
const attestations = await query.getAttestations({
  projectId: "42",
  replaced: false,
  fromTimestamp_gte: "1700000000",
  fromTimestamp_lte: "1710000000",
});

// Daily energy snapshots for charting
const snapshots = await query.getDailySnapshots({
  projectId: "42",
  dateFrom: "2025-01-01",
  dateTo: "2025-01-31",
});
// => [{ date: "2025-01-01", generatedWh: "1250000", consumedWh: "0", attestationCount: 24 }, ...]

// List all authorized attesters for a project
const attesters = await query.getProjectAttesters("42", { active: true });
```

> **Note:** `EnergyQuery` requires a deployed subgraph for the target network. Amoy is supported out of the box. For Polygon and Celo pass an explicit `subgraphUrl` once the subgraph is deployed on those networks.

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

// Or on attestations you already hold
import { aggregateReadingsByDay } from "energy-attestation-sdk";
const result = aggregateReadingsByDay(attestations, { timeZone: "America/Bogota" });
```

**Which day a reading belongs to (exact rule).** Reading `i` of an attestation with `n` readings starts at `fromTimestamp + i * (toTimestamp - fromTimestamp) / n` (integer division). The whole reading is assigned to the calendar day, **in the requested `timeZone`**, that contains its **start**; a reading is never split across days. The default time zone is `"UTC"`, which reproduces `getDailySnapshots`. Consequences:

- West of UTC, a reading that starts at 00:00 UTC belongs to the **previous** local day. Three daily readings (10, 20, 30 Wh) starting 2024-01-02T00:00Z give `America/Bogota` (UTC-5) `2024-01-01=10, 2024-01-02=20, 2024-01-03=30`, and `UTC` or `Europe/Madrid` (UTC+1 in January) `2024-01-02=10, 2024-01-03=20, 2024-01-04=30`.
- Days come from the zone's own calendar, so DST is followed and a local day can have 23 or 25 hours. 48 hourly readings of 1 Wh starting 2024-03-30T22:00Z in `Europe/Madrid` give `2024-03-30=1, 2024-03-31=23, 2024-04-01=24` (Madrid skipped an hour on 2024-03-31).
- Optional `dayAssignment: "midpoint"` (on `aggregateReadingsByDay` and `getDailyEnergy`, default `"start"`) assigns reading `i` of `n` to the day containing `from + floor((2i+1)*(to-from)/(2n))` (integer seconds) instead of its start. With it the Bogota example above becomes `2024-01-02=10, 2024-01-03=20, 2024-01-04=30`. When the span does not divide evenly the floors matter: with `to-from = 3` s and `n = 4`, start offsets are `0,0,1,2` and midpoint offsets are `0,1,1,2`. It only changes which day a whole reading lands on, never splits it, and does **not** reconcile with `getDailySnapshots` (which always uses the start); keep the default when you compare against snapshots.

`unresolved` entries are `{ id, energyWh, reason, fromTimestamp, toTimestamp }` (periods as Unix-second strings, always set), so a consumer can spread an attestation's `energyWh` itself. `energyWh` is `null` when the input attestation had none: **unknown, not zero**. An attestation with no readings and no `energyWh` is therefore listed as `empty_readings` with `energyWh: null`; one with a known `energyWh` of `0` is not listed. `energyWh` is read only for attestations that end up in `unresolved` and is echoed exactly as given; a malformed value (including `""`, whitespace-only and negative values) throws `ConfigurationError` there, while valid readings aggregate regardless of `energyWh`. A malformed reading throws `ConfigurationError` whenever the attestation's readings are processed; for a zero or negative span the readings are never parsed and the attestation is reported as `invalid_period` instead. `getDailyEnergy` rejects an unknown `timeZone` or `dayAssignment` before downloading anything.

Attestations that carry energy but have no `readings` in the subgraph cannot be split into days. They are returned in `unresolved` (never spread uniformly), and their energy is not in `days`/`totalWh`. Replaced attestations are skipped unless `includeReplaced: true`.

#### Checking the subgraph against the chain

`checkProjectIntegrity` compares a project's subgraph data with the on-chain registry accumulators and returns a report instead of throwing:

```typescript
const report = await query.checkProjectIntegrity(sdk.read, "42");
if (!report.ok) {
  for (const issue of report.issues) console.warn(issue.code, issue.message);
}
```

It checks the subgraph project total, the sum of the active attestations' `energyWh`, the sum of their `readings` and `lastToTimestamp` against the registry, and flags any attestation whose `readings` are empty (while it has energy) or do not add up to its `energyWh`. Issue codes (`IntegrityIssueCode`): `PROJECT_NOT_FOUND`, `SUBGRAPH_TOTAL_MISMATCH`, `ACTIVE_ATTESTATIONS_TOTAL_MISMATCH`, `READINGS_TOTAL_MISMATCH`, `ATTESTATION_READINGS_SUM_MISMATCH`, `ATTESTATION_READINGS_EMPTY`, `LAST_TIMESTAMP_MISMATCH`, `SUBGRAPH_INDEXING_ERRORS` and `PINNED_READ_UNAVAILABLE` (the last two are new members of the `IntegrityIssueCode` union in 1.3.0), plus `WATCHER_SUSPENDED` (1.4.0).

**Suspension (1.4.0, registry v2).** When the reader exposes `isWatcherSuspended` (`sdk.read` does), the project's watcher flag is read at the same pinned block and returned as `report.watcherSuspended` (`true` / `false`; `undefined` on a v1 registry or a reader without the method). A suspended watcher adds an informational `WATCHER_SUSPENDED` issue: it does **not** make `ok` false (suspension never alters history, so subgraph and chain must still agree) and `integrityAlerts` omits it; read `report.watcherSuspended` to alert on it separately. Totals are still compared in full, because replacements are allowed while suspended.

`ok` is `true` when there is no issue other than the informational `PINNED_READ_UNAVAILABLE` and `WATCHER_SUSPENDED`. `inconclusive: true` means the reads could not be pinned to one block (recognised errors only: `missing trie node`, `header not found`, `unknown block`, `block N not found` (also `#N`, `0xHASH`, `number N`, `with number/hash X`, optionally `is`/`was`), `does not have access to archive state`, `no state available for block`, `historical state ... is not available / not available / unavailable / pruned`, `state at block X (is|has been) pruned|not available`, `block N (is|has been) pruned`; from the subgraph: `has only indexed up to block`, `data for block number N is therefore not yet available`, `indexer (is|fell|is running) behind` (not followed by `on ...`); the issue message carries a fixed label, never the error text), so value mismatches could not be verified and may be a race. Everything else (timeouts, 429, GraphQL errors, plain "state/history not available" wording) is rethrown. **Alert rule:** use `integrityAlerts(report)`. It always returns `PROJECT_NOT_FOUND`, `SUBGRAPH_INDEXING_ERRORS` and the per-attestation readings issues, returns the four subgraph-vs-chain value mismatches only when `!inconclusive`, and never returns the informational `PINNED_READ_UNAVAILABLE` and `WATCHER_SUSPENDED`. Also alert if `inconclusive` persists for N consecutive runs. The pure variant is `evaluateProjectIntegrity({ project, activeAttestations, onChain })`.

> `iterateActiveAttestations` pages with a keyset cursor (not `skip`), so it is not subject to The Graph's 5000 `skip` cap and is safe against replacements landing mid-scan. Without `projectId` it walks the projects (`projectIds` order, else project `id` order) and pages each one: results are chronological only within a project. With a custom `orderBy`/`orderDirection` it falls back to `skip` paging, which is not safe against mid-scan replacements. The other `iterate*` helpers still page with `skip`. `checkProjectIntegrity` pins the subgraph query and the on-chain reads to the same block (the subgraph's `_meta` block) and reports it as `subgraphBlock`; it also reports `hasIndexingErrors`. If the pinned reads fail (non-archive RPC, indexer below the block) it retries once 10 blocks earlier, then compares un-pinned and returns `inconclusive: true` plus an informational `PINNED_READ_UNAVAILABLE` issue instead of throwing: see the alert rule above.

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
// 1. Current owner proposes (ZeroAddress is rejected on-chain; a new proposal overwrites the pending one)
await currentOwnerSdk.watchers.transferWatcherOwnership(watcherId, newOwnerAddress);
console.log(await currentOwnerSdk.read.getPendingWatcherOwner(watcherId)); // newOwnerAddress

// 2. The proposed address accepts, using an SDK instance whose signer is newOwnerAddress
await newOwnerSdk.watchers.acceptWatcherOwnership(watcherId);
console.log((await newOwnerSdk.read.getWatcher(watcherId)).owner); // newOwnerAddress
console.log(await newOwnerSdk.read.getPendingWatcherOwner(watcherId)); // 0x000...000 (cleared)
```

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
```

**Suspension (registry owner only).** The signer must be `sdk.read.getOwner()`.

```typescript
await ownerSdk.watchers.suspendWatcher(watcherId, "Under compliance review");
console.log(await ownerSdk.read.isWatcherSuspended(watcherId)); // true

// While suspended: attest / createProject / transferProject (from or to it) revert with
// WatcherIsSuspended. Replacements (overwriteAttestation), attester management and metadata still work.
// History is never deleted and suspension itself changes no total, but replacements stay allowed,
// so per-project / per-watcher totals can still change while suspended.

await ownerSdk.watchers.unsuspendWatcher(watcherId);
```

There is **no protocol-wide accumulator on-chain**. Protocol-wide figures come from the subgraph, which excludes suspended watchers from `Protocol` and `EnergyType` totals while keeping every per-watcher, per-project and per-attestation figure (`getActiveAttestations` and `getDailyEnergy` are **not** filtered by suspension). Read it with `query.getWatcherSuspension(watcherId)`.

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

**Decoding registry events** (any log emitted by the registry proxy, from a receipt or `provider.getLogs`):

```typescript
import { decodeRegistryEvent, type RegistryV2Events } from "energy-attestation-sdk";

for (const log of receipt.logs) {
  const ev = decodeRegistryEvent(log); // null if it is not a registry event
  if (ev?.name === "WatcherSuspended") {
    const { watcherId, reason } = ev.args as unknown as RegistryV2Events["WatcherSuspended"];
    console.log(`watcher ${watcherId} suspended: ${reason}`);
  }
}
```

New v2 events: `WatcherSuspended(watcherId, reason)`, `WatcherUnsuspended(watcherId)`, `WatcherOwnershipTransferStarted(watcherId, currentOwner, pendingOwner)`, `EnergyTypeAdminTransferStarted(currentAdmin, pendingAdmin)`. `WatcherOwnershipTransferred` and `EnergyTypeAdminTransferred` now fire on **accept**. `EnergyRevoked` was removed (it was never emitted).

**Suspension in subgraph queries (opt-in).** The suspension fields exist only on subgraph deployments with registry v2 support, so the default selections of `getWatcher`, `getWatchers`, `iterateWatchers`, `getProject` and `getProjects` do **not** include them and keep working on older deployments. Ask for them explicitly: `getWatchers({ includeSuspension: true })` (adds `suspended`, `suspendedReason`, `suspendedAt` to each watcher), `getWatchers({ suspended: true })` (filter; implies the fields), `getWatcher(id, { includeSuspension: true })`, `getProjects({ includeWatcherSuspension: true })` / `getProject(id, { includeWatcherSuspension: true })` (adds `watcher.suspended`). On an older deployment these calls reject with `this subgraph deployment predates registry v2 suspension fields`; `isSubgraphMissingSuspensionFields(error)` is the exported rule that recognises the underlying GraphQL error ("has no field `suspended`") so you can tell it from a transient failure. `getWatcherSuspension(id)` returns at most 100 suspension episodes, oldest first, and sets `suspensionsTruncated: true` when there are more.

**Telling an old subgraph from a transient error.** The opt-in calls throw `SubgraphSuspensionFieldsMissingError` (exported; `message` "this subgraph deployment predates registry v2 suspension fields…", the raw GraphQL error in `cause`). `isSubgraphMissingSuspensionFields(error)` returns `true` for that class **and** for the raw GraphQL texts listed below, so it works on either shape.

**Old-subgraph error texts matched** by `isSubgraphMissingSuspensionFields` (case-insensitive, anchored to the quoted field name, never across separate GraphQL errors): graph-node ``has no field `suspended` `` (also `suspendedReason`, `suspendedAt`, `pendingOwner`, `suspensions`), graphql-js `Cannot query field "suspended"`, and, best effort and not verified against graph-node source, the `where` forms `Field "suspended" is not defined by type "Watcher_filter"` / `Unknown field `suspended` ... Watcher_filter`.

**Where the subgraph rule is specified.** The exact rule for which totals exclude suspended watchers is the core repository's README (the same file also documents the whole subgraph), section "Suspension and global totals" (anchor `#subgraph-suspension`), with the entity fields in `subgraph/schema.graphql`. Per the registry-v2 README the subgraph ships as a **new deployment** (new version, fresh sync), so the subgraph URLs may change: this SDK does not confirm that; pass `subgraphUrl` explicitly in `EnergyQueryConfig` when you need a specific deployment.

#### Using the SDK from a public web app

All of these are `EnergyQuery` calls (no wallet, no RPC); use a deployment with registry v2 support for the suspension parts.

| Need                              | Call                                                                                            | Notes                                                                                                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global totals                     | `getProtocol()`, `getEnergyTypes()`                                                             | Generated/consumed energy and attestation totals **exclude** suspended watchers; `totalWatchers` and `totalProjects` count registrations and are not affected (subgraph rule above)                                                                                                      |
| Per-watcher figures               | `getWatchers({ includeSuspension: true, orderBy: "totalGeneratedWh" })`, `getWatcher(id, …)`    | Keep their exact values while suspended                                                                                                                                                                                                                                                  |
| Suspended notice                  | `suspended` / `suspendedReason` from the call above; `getWatcherSuspension(id)` for the history | Show a banner; do not hide the watcher                                                                                                                                                                                                                                                   |
| Projects with their watcher state | `getProjects({ includeWatcherSuspension: true })`                                               | There is no fallback on a subgraph without v2 support (it has no suspension data at all; `getWatcher(id, { includeSuspension: true })` and `getWatcherSuspension` fail there with the same "predates" error). With an RPC, `sdk.read.isWatcherSuspended(watcherId)` gives the live flag. |
| Daily series                      | `getDailyEnergy(projectId, { timeZone })`, `getActiveAttestations({ projectId })`               | Not filtered by suspension; replaced attestations are excluded                                                                                                                                                                                                                           |

`iterateActiveAttestations` (and therefore `getDailyEnergy`) pages with a keyset cursor in the default order (`fromTimestamp` ascending), so it is not subject to The Graph's 5000-record `skip` cap. A custom `orderBy` / `orderDirection` falls back to `skip` paging, which is capped and not safe against replacements landing mid-scan.

A runnable end-to-end version of the snippets above (two-step handover, event decoding, suspension) is in [`examples/registry-v2.ts`](examples/registry-v2.ts); it needs testnet keys through environment variables and is type-checked by `npm run typecheck`.

**Indexers and the UID rule.** Anything that follows replacement chains or maps periods to attestations assumes EAS UIDs are never reused. The exact off-chain rule that detects violations (every UID introduced once, `bytes32(0)` never valid, ordering by `(blockNumber, logIndex)`, seen-set scoped to one proxy on one chain, reorg handling) is specified in the core repository, README section "How it works", item 10 ("Trust model") paragraph "UIDs recorded by v1 and a directly authorized resolver" and its "For indexers" note and `docs/UPGRADE-v2.md` section "Legacy UIDs", with a reference implementation in `test/uidRule.ts`. The SDK does not implement it; `getReplacementUID` chains should stop at a UID already seen.

---

### Registry v2 coverage (fit check)

Every public capability of the registry v2 core and the SDK API that exposes it. "Test" files are under `test/`.

| Core feature                                                                                                             | SDK API                                                                                                                                        | Test                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `acceptWatcherOwnership(watcherId)`                                                                                      | `sdk.watchers.acceptWatcherOwnership`, `estimateAcceptWatcherOwnershipGas`                                                                     | `registry-v2.test.ts` "WatcherModule v2 write helpers"                                     |
| `transferWatcherOwnership` (now step 1, `ZeroAddress`, overwrite pending)                                                | `sdk.watchers.transferWatcherOwnership` (same signature)                                                                                       | `modules/watcher.test.ts`, `registry-v2.test.ts`                                           |
| `getPendingWatcherOwner(watcherId)`                                                                                      | `sdk.read.getPendingWatcherOwner`                                                                                                              | `registry-v2.test.ts` "ReadModule v2 views"                                                |
| `acceptEnergyTypeAdmin()`                                                                                                | `sdk.energyTypes.acceptEnergyTypeAdmin`, `estimateAcceptEnergyTypeAdminGas`                                                                    | `registry-v2.test.ts` "EnergyTypeModule v2 write helpers"                                  |
| `transferEnergyTypeAdmin` (now step 1)                                                                                   | `sdk.energyTypes.transferEnergyTypeAdmin`                                                                                                      | `modules/energy-type.test.ts`, `registry-v2.test.ts`                                       |
| `getPendingEnergyTypeAdmin()`                                                                                            | `sdk.read.getPendingEnergyTypeAdmin`                                                                                                           | `registry-v2.test.ts`                                                                      |
| `registerEnergyType` rejects an already registered id                                                                    | `sdk.energyTypes.registerEnergyType` (id 0 rejected before sending; `EnergyTypeAlreadyRegistered` decoded)                                     | `registry-v2.test.ts`, `modules/energy-type.test.ts`                                       |
| `suspendWatcher(watcherId, reason)` (registry owner)                                                                     | `sdk.watchers.suspendWatcher`, `estimateSuspendWatcherGas`                                                                                     | `registry-v2.test.ts`                                                                      |
| `unsuspendWatcher(watcherId)` (registry owner)                                                                           | `sdk.watchers.unsuspendWatcher`, `estimateUnsuspendWatcherGas`                                                                                 | `registry-v2.test.ts`                                                                      |
| `isWatcherSuspended(watcherId)`                                                                                          | `sdk.read.isWatcherSuspended(id, blockTag?)`                                                                                                   | `registry-v2.test.ts`                                                                      |
| Suspension blocks `recordAttestation`, `registerProject`, `transferProject`; replacements allowed                        | `WatcherIsSuspended` decoded for `attest`, `createProject`, `transferProject`; docs on each method                                             | `registry-v2.test.ts` (error decoding); on-chain behavior is core-tested                   |
| Suspended watcher in the subgraph (global totals exclude it)                                                             | `query.getWatcherSuspension`; `checkProjectIntegrity` flags it (`watcherSuspended`, `WATCHER_SUSPENDED`)                                       | `registry-v2.test.ts` "integrity check and suspension", "EnergyQuery.getWatcherSuspension" |
| `getAttestationRecord(uid)`, `hasAttestationRecord(uid)`                                                                 | `sdk.read.getAttestationRecord`, `hasAttestationRecord`                                                                                        | `registry-v2.test.ts`                                                                      |
| `getProjectContext(projectId)`                                                                                           | `sdk.read.getProjectContext`                                                                                                                   | `registry-v2.test.ts`                                                                      |
| Events `WatcherSuspended`, `WatcherUnsuspended`, `WatcherOwnershipTransferStarted`, `EnergyTypeAdminTransferStarted`     | `decodeRegistryEvent`, `RegistryV2Events`, `ENERGY_REGISTRY_ABI`                                                                               | `registry-v2.test.ts` "decodeRegistryEvent", `events.test.ts`                              |
| `EnergyRevoked` removed                                                                                                  | removed from the ABI and tests                                                                                                                 | `events.test.ts`, `registry-v2.test.ts` "ABI surface"                                      |
| 11 new custom errors                                                                                                     | `ContractErrorCode.*`, `ContractRevertError.description`                                                                                       | `registry-v2.test.ts` "typed errors for the v2 custom errors"                              |
| `recordAttestation`, `recordReplacement`, `recordRevocation` (resolver-only)                                             | Not exposed on purpose: only an authorized resolver can call them; use `attest` / `overwriteAttestation`                                       | n/a                                                                                        |
| `authorizeResolver`, `deauthorizeResolver`, `upgradeToAndCall`, `transferOwnership` / `acceptOwnership` (registry owner) | Not exposed: owner operations done through a Safe / the core repo's scripts. Reads: `read.getOwner`, `getPendingOwner`, `isAuthorizedResolver` | n/a                                                                                        |

---

## Configuration

The SDK supports two initialization methods:

- **`EnergySDK.fromPrivateKey(config)`** — for Node.js scripts, IoT devices, and backends
- **`EnergySDK.fromSigner(config)`** — for browser wallets (MetaMask, WalletConnect) and multisig signers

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
};
```

Example override:

```typescript
const sdk = await EnergySDK.fromSigner({
  signer,
  network: Network.CELO,
  tx: {
    minPriorityFeeGwei: 30,
    maxFeeMultiplier: 2,
  },
});
```

### `EnergyQueryConfig`

| Field         | Type      | Required | Description                                                                                                         |
| ------------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `network`     | `Network` | Yes      | Target network — determines the default subgraph URL                                                                |
| `apiKey`      | `string`  | Yes\*    | Your personal API key from [The Graph Studio](https://thegraph.com/studio). Required to query the hosted subgraphs. |
| `subgraphUrl` | `string`  | No       | Override the default subgraph URL (e.g. for self-hosted deployments)                                                |

> `subgraphUrl` may be an `https://` URL, a relative proxy path (`/api/subgraph/<id>`) or an `http://` URL. The constructor throws `ConfigurationError` for embedded credentials (`user:pass@`), non-http(s) schemes, and an `apiKey` that would be sent over plain `http` to a **public** host (scheme-relative `//host` and `/\\host` forms count as potentially http) (loopback, RFC1918, single-label docker names and `host.docker.internal` are exempt). This is stricter than 1.2.0. Error messages have the key and URL redacted on a best-effort basis and keep a safe error code (e.g. `ECONNREFUSED`); do not rely on that to log secrets.
>
> Dependency note: this repository overrides `ws` to a patched version for its own development installs. The override does not travel with the package; consumers get whatever `ws` their own `ethers` install resolves, unless they add their own override or pass their own provider (the SDK itself only uses HTTP `JsonRpcProvider`).

> \* Each developer brings their own free API key. The subgraphs are shared infrastructure — you don't need to deploy your own.

```typescript
const query = new EnergyQuery({
  network: Network.AMOY,
  apiKey: process.env.GRAPH_API_KEY,
});

const query = new EnergyQuery({
  network: Network.POLYGON,
  apiKey: process.env.GRAPH_API_KEY,
});

const query = new EnergyQuery({
  network: Network.CELO,
  apiKey: process.env.GRAPH_API_KEY,
});
```

### Supported Networks

| Network                | Enum              | Registry                                     | Schema UID                                                           | Subgraph |
| ---------------------- | ----------------- | -------------------------------------------- | -------------------------------------------------------------------- | -------- |
| Celo Mainnet           | `Network.CELO`    | `0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1` | `0xb9c136082a935b39c6e276ea137ac489bdc090aac17a116347c7ea90442ef7e0` | ✅ Live  |
| Polygon Mainnet        | `Network.POLYGON` | `0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1` | `0xb9c136082a935b39c6e276ea137ac489bdc090aac17a116347c7ea90442ef7e0` | ✅ Live  |
| Polygon Amoy (testnet) | `Network.AMOY`    | `0x059D4655941204cf6aaC1cF578Aa9dc5D3ed6B39` | `0x4673141c77c3d54962edf6ef7f25a0c62656f9bd08138b4c4f9561413c235435` | ✅ Live  |

All three networks are fully supported — all addresses and subgraph URLs are auto-resolved, zero config needed.

### Init examples

```typescript
// --- Private key (scripts, IoT, backends) ---

// Simplest — everything auto-resolved (Amoy)
const sdk = await EnergySDK.fromPrivateKey({
  privateKey: process.env.PRIVATE_KEY,
  network: Network.AMOY,
});

// Production — custom RPC to avoid rate limits
const sdk = await EnergySDK.fromPrivateKey({
  privateKey: process.env.PRIVATE_KEY,
  network: Network.CELO,
  rpcUrl: "https://my-alchemy-endpoint.com",
});

// --- Browser wallet (MetaMask, WalletConnect, etc.) ---

import { BrowserProvider } from "ethers";

const signer = await new BrowserProvider(window.ethereum).getSigner();
const sdk = await EnergySDK.fromSigner({
  signer,
  network: Network.CELO,
});
```

---

## API Reference

### Modules

The SDK is organized into five focused modules, each accessible as a property on the SDK instance:

```typescript
sdk.watchers; //     WatcherModule    — create and manage watchers (organizations)
sdk.projects; //     ProjectModule    — create and manage energy projects
sdk.attesters; //    AttesterModule   — manage attester authorization
sdk.attestations; // AttestationModule — submit and correct energy readings
sdk.energyTypes; //  EnergyTypeModule — register and manage energy types (admin only)
sdk.read; //         ReadModule       — query on-chain state (view functions, no gas)
```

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

| Method                                       | Returns                                   | Description                                                                  |
| -------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| `createProject(watcherId, name, energyType)` | `{ projectId, name, energyType, txHash }` | Register a project under a watcher                                           |
| `deregisterProject(projectId)`               | `{ txHash }`                              | Deactivate a project (no new attestations allowed)                           |
| `transferProject(projectId, toWatcherId)`    | `{ txHash }`                              | Move a project to a different watcher (v2: neither watcher may be suspended) |
| `setProjectMetadataURI(projectId, uri)`      | `{ txHash }`                              | Set/update IPFS or HTTPS metadata link                                       |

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
| `revokeAttestation(uid)`       | `{ txHash }`         | Invalidate an attestation without a replacement                   |

#### `AttestParams`

```typescript
{
  projectId: number;                     // The project to submit readings for
  readings: bigint[];                    // Energy in Wh per interval (must be non-negative)
  readingIntervalMinutes: Interval | number; // Minutes between readings (e.g., Interval.Hourly or 60)
  fromTimestamp: number | bigint;        // Start of period (Unix seconds)
  method: string;                        // "manual" | "iot" | "estimated"
  metadataURI?: string;                  // Optional IPFS/HTTPS link to evidence
}
```

#### `OverwriteAttestParams`

Extends `AttestParams` with:

- `refUID: string` — the bytes32 UID of the attestation being replaced.

> The replacement must cover the **exact same time period** as the original (same `fromTimestamp` and derived `toTimestamp`).

#### `ZeroPeriodParams`

```typescript
{
  projectId: number;   // The project to record the zero period for
  interval: Interval;  // Length of the period (e.g., Interval.Daily)
  method?: string;     // Defaults to "0 report"
  metadataURI?: string;
}
```

`fromTimestamp` is auto-fetched from the project's last attested timestamp. The replacement can use any interval combination that covers the same total duration — for example, a `Interval.Daily` zero period can later be replaced with 24 hourly readings.

> **Prerequisite:** The project must have at least one prior attestation. If `getProjectLastTimestamp()` returns `0` (no prior attestations), `attestZeroPeriod` throws a `ConfigurationError`. Submit a regular `attest()` call first to establish the chain.

#### `BatchAttestResult`

```typescript
{
  uids: string[];  // EAS UIDs for each submitted attestation (order matches input params)
  txHash: string;  // Transaction hash
}
```

#### Revoking an attestation

Use `revokeAttestation` to permanently invalidate a specific attestation without providing a replacement. Once revoked, the EAS UID is marked as revoked on-chain.

> **Important:** The `EnergyAttestationResolver` **blocks direct revocations** (`DirectRevocationBlocked`) to preserve the sequential attestation chain. `revokeAttestation` will revert on-chain if a resolver is attached to the schema. Use `overwriteAttestation` whenever you have corrected data to submit. Only call `revokeAttestation` in cases where no replacement data exists — for example, to invalidate a fraudulent or test attestation on a schema without a blocking resolver.

```typescript
const { txHash } = await sdk.attestations.revokeAttestation(
  "0xabc...def", // EAS UID of the attestation to revoke
);
```

---

### `sdk.read`

All methods are **gas-free** view calls — they query on-chain state directly without sending transactions:

> For listing, filtering, pagination, time-series, and aggregated queries, use [`EnergyQuery`](#energyquery) instead.

| Method                                        | Returns             | Description                                                                                |
| --------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------ |
| `getWatcher(watcherId)`                       | `Watcher`           | Watcher metadata (owner, name, active)                                                     |
| `getProject(projectId)`                       | `Project`           | Project metadata (watcher, name, energy type)                                              |
| `isProjectRegistered(projectId)`              | `boolean`           | Whether a project is active                                                                |
| `isWatcherRegistered(watcherId)`              | `boolean`           | Whether a watcher is active                                                                |
| `getProjectLastTimestamp(projectId)`          | `bigint`            | Chain tip — where next attestation must start                                              |
| `getTotalGeneratedEnergy(projectId)`          | `bigint`            | Cumulative Wh generated by a project                                                       |
| `getTotalConsumedEnergy(projectId)`           | `bigint`            | Cumulative Wh consumed by a project                                                        |
| `getTotalGeneratedEnergyByWatcher(watcherId)` | `bigint`            | Cumulative Wh generated across all projects                                                |
| `getTotalConsumedEnergyByWatcher(watcherId)`  | `bigint`            | Cumulative Wh consumed across all projects                                                 |
| `getWatcherProjects(watcherId)`               | `bigint[]`          | All project IDs under a watcher                                                            |
| `isProjectAttester(projectId, attester)`      | `boolean`           | Check project-level authorization                                                          |
| `isWatcherAttester(watcherId, attester)`      | `boolean`           | Check watcher-level authorization                                                          |
| `getProjectMetadataURI(projectId)`            | `string`            | IPFS/HTTPS metadata link                                                                   |
| `getProjectEnergyType(projectId)`             | `number`            | Energy type ID (0 = consumer, 1+ = generator)                                              |
| `getReplacementUID(uid)`                      | `string`            | Follow the replacement chain for audit                                                     |
| `getAttestedPeriodUID(projectId, from, to)`   | `string`            | Look up which attestation covers a period                                                  |
| `getAttestedPeriodStartUID(projectId, from)`  | `string`            | Look up attestation by start timestamp only                                                |
| `getNextProjectId()`                          | `bigint`            | Next project ID that will be assigned                                                      |
| `getNextWatcherId()`                          | `bigint`            | Next watcher ID that will be assigned                                                      |
| `getProjectWatcherId(projectId)`              | `bigint`            | Which watcher owns a project                                                               |
| `getProjectType(projectId)`                   | `number`            | Derived direction: `0` = generator, `1` = consumer (unknown project also `1`)              |
| `isAuthorizedResolver(resolver)`              | `boolean`           | Check if an address is an authorized resolver                                              |
| `isEnergyTypeRegistered(id)`                  | `boolean`           | Check if an energy type ID is registered                                                   |
| `getEnergyTypeName(id)`                       | `string`            | Human-readable name for an energy type ID                                                  |
| `getEnergyTypeAdmin()`                        | `string`            | Address of the energy type admin                                                           |
| `getWatcherProjectsWithDetails(watcherId)`    | `Project[]`         | All projects under a watcher with full metadata                                            |
| `getAttestationData(uid)`                     | `AttestationData`   | Fetch and decode attestation data by EAS UID                                               |
| `getProjectStats(projectId)`                  | `ProjectStats`      | Project metadata + energy totals + last timestamp in one call                              |
| `getWatcherStats(watcherId)`                  | `WatcherStats`      | Watcher metadata + generated and consumed totals in one call                               |
| `isWatcherSuspended(watcherId, blockTag?)`    | `boolean`           | v2: whether the registry owner suspended the watcher                                       |
| `getPendingWatcherOwner(watcherId)`           | `string`            | v2: proposed owner of a watcher (zero address if none)                                     |
| `getPendingEnergyTypeAdmin()`                 | `string`            | v2: proposed energy type admin (zero address if none)                                      |
| `getAttestationRecord(uid)`                   | `AttestationRecord` | v2: stored `{ toTimestamp, energyWh, exists }`; `exists: false` for unknown or pre-v2 UIDs |
| `hasAttestationRecord(uid)`                   | `boolean`           | v2: whether the attestation has a registry record                                          |
| `getProjectContext(projectId)`                | `ProjectContext`    | v2: `{ registered, watcherId, energyType }` in one call                                    |
| `getOwner()`                                  | `string`            | Current owner of the EnergyRegistry contract                                               |
| `getPendingOwner()`                           | `string`            | Pending owner during a 2-step ownership transfer (zero address if none)                    |

#### `AttestationData`

The decoded attestation data returned by `getAttestationData(uid)`:

```typescript
{
  projectId: bigint;
  readingCount: number;
  readingIntervalMinutes: number;
  readings: bigint[];        // Individual Wh readings
  fromTimestamp: bigint;     // Period start (Unix seconds)
  method: string;            // "manual" | "iot" | "estimated"
  metadataURI: string;       // "" if not set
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
{
  project: Project; // Metadata (name, watcherId, energyType, registered)
  totalGenerated: bigint; // Cumulative Wh generated
  totalConsumed: bigint; // Cumulative Wh consumed
  lastTimestamp: bigint; // Chain tip — where next attestation must start
  metadataURI: string; // IPFS/HTTPS metadata link
}
```

#### `WatcherStats`

```typescript
{
  watcher: Watcher; // Metadata (owner, name, registered)
  totalGenerated: bigint; // Cumulative Wh generated across all projects
  totalConsumed: bigint; // Cumulative Wh consumed across all projects
}
```

---

### `EnergyQuery`

`EnergyQuery` is a **standalone class** — independent of `EnergySDK`, no private key required — for querying the indexed subgraph. All methods return typed entities and support filtering and pagination.

> BigInt fields (energy totals, timestamps, block numbers) are returned as `string` to avoid JavaScript precision loss. Convert with `BigInt(value)` when arithmetic is needed.

#### Protocol

| Method          | Returns                    | Description                                    |
| --------------- | -------------------------- | ---------------------------------------------- |
| `getProtocol()` | `SubgraphProtocol \| null` | Global stats: total watchers, projects, energy |

#### Energy Types

| Method             | Returns                | Description                             |
| ------------------ | ---------------------- | --------------------------------------- |
| `getEnergyTypes()` | `SubgraphEnergyType[]` | All registered energy types with totals |

#### Watchers

| Method                                  | Returns                              | Description                                                                                  |
| --------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `getWatcher(id)`                        | `SubgraphWatcherDetail \| null`      | Single watcher with projects, attesters, and ownership history                               |
| `getWatchers(filters?)`                 | `PageResult<SubgraphWatcher>`        | Paged watcher list with `items` and `hasMore`                                                |
| `iterateWatchers(filters?)`             | `AsyncGenerator<SubgraphWatcher>`    | Async iterator across all pages matching filters                                             |
| `getWatcherOwnershipHistory(watcherId)` | `SubgraphWatcherOwnershipTransfer[]` | Full ownership transfer history for a watcher                                                |
| `getWatcherSuspension(watcherId)`       | `SubgraphWatcherSuspension \| null`  | v2 subgraph: `suspended`, reason, episodes (max 100, `suspensionsTruncated`), `pendingOwner` |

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

| Field                      | Type                                                                           | Default       |
| -------------------------- | ------------------------------------------------------------------------------ | ------------- |
| `first`                    | `number`                                                                       | `100`         |
| `skip`                     | `number`                                                                       | `0`           |
| `orderBy`                  | `"createdAt" \| "totalGeneratedWh" \| "totalConsumedWh" \| "attestationCount"` | `"createdAt"` |
| `orderDirection`           | `"asc" \| "desc"`                                                              | `"desc"`      |
| `watcherId`                | `string`                                                                       | —             |
| `energyTypeId`             | `string` — use `"0"` for consumers, `"1"`–`"13"` for generators                | —             |
| `registered`               | `boolean`                                                                      | —             |
| `includeWatcherSuspension` | `boolean`: also select `watcher.suspended` (v2 subgraph, opt-in)               | `false`       |

`getProject(id, { includeWatcherSuspension })` takes the same option.

#### Attestations

| Method                          | Returns                                     | Description                                       |
| ------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| `getAttestation(uid)`           | `SubgraphEnergyAttestation \| null`         | Single attestation by EAS UID (bytes32 hex)       |
| `getAttestations(filters?)`     | `PageResult<SubgraphEnergyAttestation>`     | Paged attestation list with `items` and `hasMore` |
| `iterateAttestations(filters?)` | `AsyncGenerator<SubgraphEnergyAttestation>` | Async iterator across all pages matching filters  |

#### `AttestationFilters`

| Field               | Type                                                                                                                  | Default           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `first`             | `number`                                                                                                              | `100`             |
| `skip`              | `number`                                                                                                              | `0`               |
| `orderBy`           | `"fromTimestamp" \| "blockTimestamp" \| "energyWh"`                                                                   | `"fromTimestamp"` |
| `orderDirection`    | `"asc" \| "desc"`                                                                                                     | `"asc"`           |
| `projectId`         | `string`                                                                                                              | —                 |
| `projectIds`        | `string[]` — several projects in one query; ignored with `projectId`                                                  | —                 |
| `attester`          | `string`                                                                                                              | —                 |
| `replaced`          | `boolean` — `false` returns only active attestations; omitted returns replaced and active (double counts when summed) | —                 |
| `fromTimestamp_gte` | `string` — Unix seconds                                                                                               | —                 |
| `fromTimestamp_lte` | `string` — Unix seconds                                                                                               | —                 |
| `toTimestamp_gte`   | `string` — Unix seconds                                                                                               | —                 |
| `toTimestamp_lte`   | `string` — Unix seconds                                                                                               | —                 |
| `energyTypeId`      | `string` — use `"0"` for consumer, `"1"`–`"13"` for generators                                                        | —                 |

| Method                                    | Returns                                     | Description                                                              |
| ----------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ |
| `getActiveAttestations(filters)`          | `PageResult<SubgraphEnergyAttestation>`     | Same as `getAttestations` with `replaced: false` forced                  |
| `iterateActiveAttestations(filters)`      | `AsyncGenerator<SubgraphEnergyAttestation>` | Async iterator over active attestations                                  |
| `getDailyEnergy(projectId, options)`      | `AggregateReadingsResult`                   | Local-day energy from active readings (`timeZone`, `dateFrom`, `dateTo`) |
| `checkProjectIntegrity(chain, projectId)` | `ProjectIntegrityReport`                    | Subgraph vs on-chain registry mismatches (`chain` = `sdk.read`)          |

Standalone helpers: `aggregateReadingsByDay`, `evaluateProjectIntegrity`, `filterActiveAttestations`, `isActiveAttestation`, `readingStartTimestamp`, `timestampToDate`, `timestampToUtcDate`, `DAILY_SNAPSHOT_TIME_ZONE`.

#### Daily Snapshots

Days are **UTC** calendar days. See [Daily snapshots are UTC days](#daily-snapshots-are-utc-days-local-days-from-readings).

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

---

## Gas Estimation

Every write method has a corresponding `estimate*Gas` variant that performs a dry-run simulation and returns the estimated gas units as a `bigint` — **without sending a transaction**. This is useful for fee budgeting, preflight checks, or surfacing authorization errors before committing gas.

```typescript
// Estimate gas before attesting
const gas = await sdk.attestations.estimateAttestGas({
  projectId: 1,
  readings: [1500n, 1800n],
  readingIntervalMinutes: 60,
  fromTimestamp: 1700000000,
  method: "iot",
});
console.log(`Estimated gas: ${gas}`); // e.g. 120000n

// Estimate gas for a correction
const gas = await sdk.attestations.estimateOverwriteAttestationGas({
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

| Method                                             | Estimates gas for              |
| -------------------------------------------------- | ------------------------------ |
| `estimateCreateProjectGas(watcherId, name, type)`  | `createProject(...)`           |
| `estimateDeregisterProjectGas(projectId)`          | `deregisterProject(projectId)` |
| `estimateTransferProjectGas(projectId, watcherId)` | `transferProject(...)`         |
| `estimateSetProjectMetadataURIGas(projectId, uri)` | `setProjectMetadataURI(...)`   |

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

For the registry v2 reasons that need more than their name to act on (`WatcherIsSuspended`, `WatcherNotSuspended`, `UnauthorizedPendingWatcherOwner`, `UnauthorizedPendingEnergyTypeAdmin`, `ZeroAddress`, `EnergyTypeAlreadyRegistered`, `EnergyValueTooLarge`, `InvalidPeriod`, `ZeroAttestationUid`, `AttestationRecordExists`, `ReplacementUidEqualsOld`) `error.description` carries a plain-language explanation; it is `undefined` for every other error. `error.message` is unchanged (`Contract reverted: <name> (source: <source>)`). `describeContractError(name, args)` returns the same text.

### Error types

| Error                 | When                                                               |
| --------------------- | ------------------------------------------------------------------ |
| `ConfigurationError`  | Invalid SDK config or method params (caught **before** sending tx) |
| `ContractRevertError` | On-chain revert with decoded error name, args, and source contract |
| `TransactionError`    | Transaction failure without decodable revert data                  |

#### `ConfigurationError` conditions

`ConfigurationError` is thrown before any transaction is sent. Common triggers:

| Scenario                                                                                              | Method(s)                                                                                                         | Message                                           |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Invalid Ethereum address passed as `attester`                                                         | `addAttester`, `removeAttester`, `addAttesters`, `removeAttesters`, `addWatcherAttester`, `removeWatcherAttester` | "Invalid address: ..."                            |
| Invalid `newOwner` address                                                                            | `transferWatcherOwnership`                                                                                        | "Invalid address: ..."                            |
| `fromSigner` called with a signer that has no attached provider                                       | `EnergySDK.fromSigner`                                                                                            | "Signer must have an attached provider"           |
| `fromSigner` signer's chain ID doesn't match the configured `network`                                 | `EnergySDK.fromSigner`                                                                                            | "Signer chain ID ... does not match expected ..." |
| `attestZeroPeriod` called when the project has no prior attestation (chain tip is 0)                  | `attestZeroPeriod`, `estimateAttestZeroPeriodGas`                                                                 | "No prior attestation found for project ..."      |
| `overwriteAttestation` `refUID` doesn't exist on-chain                                                | `overwriteAttestation`, `estimateOverwriteAttestationGas`                                                         | "Original attestation not found: ..."             |
| `overwriteAttestation` original was already replaced                                                  | `overwriteAttestation`, `estimateOverwriteAttestationGas`                                                         | "Original attestation has already been replaced"  |
| `overwriteAttestation` replacement period doesn't match original                                      | `overwriteAttestation`, `estimateOverwriteAttestationGas`                                                         | "Period mismatch: ..."                            |
| Any value in `readings` is negative                                                                   | `attest`, `overwriteAttestation`, `attestBatch`, and their `estimate*` variants                                   | "readings[N] is negative ..."                     |
| Computed `toTimestamp` would overflow `uint64` (`fromTimestamp + count × interval × 60 > uint64 max`) | `attest`, `overwriteAttestation`, `attestBatch`, and their `estimate*` variants                                   | "computed toTimestamp (...) exceeds uint64 max"   |

### Common contract errors

| Error                                                                      | Source   | Meaning                                                                                                                   |
| -------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `UnauthorizedAttester`                                                     | Resolver | Wallet is not whitelisted for this project                                                                                |
| `ProjectNotRegistered`                                                     | Both     | Project ID doesn't exist or was deregistered                                                                              |
| `NonSequentialAttestation`                                                 | Registry | `fromTimestamp` doesn't match the previous `toTimestamp`                                                                  |
| `PeriodAlreadyAttested`                                                    | Registry | This exact time period already has an attestation                                                                         |
| `PeriodStartAlreadyAttested`                                               | Registry | An attestation already starts at this `fromTimestamp`                                                                     |
| `InvalidReadingsLength`                                                    | Resolver | `readings.length` doesn't match `readingCount`                                                                            |
| `InvalidReadingCount`                                                      | Resolver | Reading count is zero                                                                                                     |
| `InvalidReadingInterval`                                                   | Resolver | `readingIntervalMinutes` is zero                                                                                          |
| `InvalidMethod`                                                            | Resolver | Empty method string                                                                                                       |
| `InvalidTimestamps`                                                        | Resolver | Derived `toTimestamp` is not after `fromTimestamp`                                                                        |
| `ReplacementPeriodMismatch`                                                | Both     | Replacement attestation covers a different period than original                                                           |
| `ReplacementProjectMismatch`                                               | Resolver | Replacement references an attestation from a different project                                                            |
| `AttestationAlreadyReplaced`                                               | Registry | The referenced attestation was already replaced once                                                                      |
| `AttestationNotFound`                                                      | Registry | The referenced `refUID` does not exist on-chain                                                                           |
| `DirectRevocationBlocked`                                                  | Registry | Direct revocation is blocked; use `overwriteAttestation` instead                                                          |
| `WatcherNotRegistered`                                                     | Registry | Watcher ID doesn't exist                                                                                                  |
| `UnauthorizedWatcherOwner`                                                 | Registry | Caller is not the watcher's owner                                                                                         |
| `AttesterAlreadyAuthorized`                                                | Registry | Attester is already whitelisted for this project                                                                          |
| `AttesterNotAuthorized`                                                    | Registry | Attester is not whitelisted; cannot remove a wallet that isn't added                                                      |
| `EmptyAttesterArray`                                                       | Registry | Batch add/remove called with an empty array                                                                               |
| `EnergyTypeNotRegistered`                                                  | Registry | `removeEnergyType` of an id that is not registered                                                                        |
| `InvalidEnergyType`                                                        | Registry | `registerProject` with an unregistered type, or `registerEnergyType(0)` (v2)                                              |
| `UnauthorizedResolver`                                                     | Registry | Caller is not an authorized resolver (registry-level guard)                                                               |
| `UnauthorizedEnergyTypeAdmin`                                              | Registry | Caller is not the energy type admin                                                                                       |
| `OwnableUnauthorizedAccount`                                               | Registry | Caller is not the contract owner (e.g. `upgradeToAndCall`, `suspendWatcher`)                                              |
| `WatcherIsSuspended`                                                       | Registry | v2: the watcher is suspended (new attestation, `createProject`, `transferProject`; or `suspendWatcher` twice)             |
| `WatcherNotSuspended`                                                      | Registry | v2: `unsuspendWatcher` on a watcher that is not suspended                                                                 |
| `UnauthorizedPendingWatcherOwner`                                          | Registry | v2: `acceptWatcherOwnership` by an address that was not proposed                                                          |
| `UnauthorizedPendingEnergyTypeAdmin`                                       | Registry | v2: `acceptEnergyTypeAdmin` by an address that was not proposed                                                           |
| `ZeroAddress`                                                              | Registry | v2: a transfer proposal to the zero address                                                                               |
| `EnergyTypeAlreadyRegistered`                                              | Registry | v2: `registerEnergyType` of an id that is already registered                                                              |
| `EnergyValueTooLarge`                                                      | Registry | v2: an attestation total above `uint192` max (registry guard)                                                             |
| `InvalidPeriod`                                                            | Registry | v2: `toTimestamp <= fromTimestamp` reached the registry (the resolver normally rejects it first with `InvalidTimestamps`) |
| `ZeroAttestationUid`, `AttestationRecordExists`, `ReplacementUidEqualsOld` | Registry | v2: write guards against a non-standard resolver; the deployed resolver cannot trigger them                               |
| `InsufficientValue`                                                        | Resolver | Resolver requires ETH payment but none was sent                                                                           |
| `InvalidEAS`                                                               | Resolver | Invalid EAS address passed to resolver constructor                                                                        |
| `InvalidLength`                                                            | Resolver | Encoded attestation data has wrong length                                                                                 |
| `AccessDenied`                                                             | Resolver | Resolver access control check failed                                                                                      |
| `EnforcedPause`                                                            | Resolver | Resolver is paused; attestations temporarily blocked                                                                      |
| `TimestampOverflow`                                                        | Resolver | Timestamp arithmetic overflowed `uint64`                                                                                  |

---

## Energy Types

Projects are classified by their energy source at registration. This classification is **permanent** and determines how readings are accumulated:

- **Consumer** (`energyType = 0`) — readings flow into the **consumed** accumulator
- **Generator** (`energyType = 1–13`) — readings flow into the **generated** accumulator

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
  encodeAttestationData, // ABI-encode attestation params into bytes
  decodeAttestationData, // Decode bytes back into structured params
  computeToTimestamp, //    Derive toTimestamp from from + count * interval
  sumReadings, //           Sum a bigint[] of readings into total Wh
  ATTESTATION_SCHEMA, //   The EAS schema string
  ENERGY_TYPE_NAMES, //    Map of energy type IDs to human-readable names
  CHAIN_IDS, //             EVM chain IDs for all supported networks
} from "energy-attestation-sdk";

// Example: compute the end timestamp of a 24-hour hourly report
const toTimestamp = computeToTimestamp(1700000000, 24, 60);
// => 1700086400 (1700000000 + 24 * 60 * 60)

// Example: sum readings to get total energy
const total = sumReadings([1500n, 1800n, 2100n, 1900n]);
// => 7300n Wh

// Example: switch MetaMask to the correct network before signing
import { CHAIN_IDS, Network } from "energy-attestation-sdk";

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
│                    (requires private key)                    │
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

- **EnergyRegistry** — Permanent state contract deployed behind a UUPS proxy (SDK 1.4.0 targets implementation v2; see [Compatibility](#compatibility)). The **proxy address never changes** — always use the proxy address as `registryAddress` in SDK config. Stores watchers, projects, attester whitelists, and cumulative energy totals. Persists across both resolver and registry implementation upgrades.
- **EnergyAttestationResolver** — EAS resolver that validates attestation data (readings, timestamps, authorization) and delegates state writes to the registry. Stateless and replaceable without data migration.

**Key design decisions:**

- Attestations are submitted through EAS's `attest()` function, which triggers the resolver's `onAttest` hook for validation before data is recorded.
- **Direct revocations are blocked** to preserve the sequential attestation chain. Corrections are always done via the replacement mechanism (`overwriteAttestation`).
- The resolver can be upgraded independently — just deploy a new one, authorize it on the registry, and pause the old one. No data migration needed.
- `EnergyQuery` is fully independent — frontends, dashboards, and analytics tools can query indexed data without a wallet or RPC connection.

---

## License

MIT
