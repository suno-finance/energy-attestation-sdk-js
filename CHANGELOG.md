# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.3.0] - 2026-12-18

First release with **EnergyRegistry v2** support (the registry upgrade behind the unchanged proxy addresses). **1.3.0 is not published yet: the latest version on npm is 1.2.0.** This section lists every change **relative to 1.2.0**, including the work developed before the registry v2 support (see "Also in this release" below).

### Upgrading from 1.2.0: what can break

Everything that worked in 1.2.0 still works against a v1 registry, with these exceptions and behavior changes:

- **Stricter `EnergyQuery` configuration checks**: the constructor now throws `ConfigurationError` for `subgraphUrl` with embedded credentials, a non-http(s) absolute scheme, an `apiKey` that would travel over plain `http://` to a public host, or an `apiKey` with whitespace or control characters (details under **Changed**).
- **Page-size limit in `EnergyQuery`**: paged methods and `iterate*` helpers now throw `ConfigurationError` for `first` above 999 (and the `iterate*` helpers for `first` below 1, which used to loop forever with `0`). The limit is fixed in the SDK, so it also applies to a self-hosted graph-node with a raised `GRAPH_GRAPHQL_MAX_FIRST`.
- **Query errors no longer carry the raw transport/provider error as `cause`** (the SDK throws its own error with the key and URL redacted, best effort); a safe `error.code` is kept.
- **`transferProject` and `estimateTransferProjectGas` are removed.** Registry v2 removed the one-step `transferProject` (its selector no longer exists on the proxy) in favour of a two-step transfer the target watcher must accept; use `proposeProjectTransfer` / `acceptProjectTransfer(projectId, expectedToWatcherId)` / `cancelProjectTransfer` (see Added). Against a v1 registry, encode the v1 call yourself or keep SDK 1.2.0 for that operation (README, "Two-step project transfer").
- **v2 semantics of two existing calls** (signatures unchanged): `transferWatcherOwnership` and `transferEnergyTypeAdmin` only _propose_ on a v2 registry; the proposed address must call the new accept helper. On v1 they still transfer in one step.
- **Wider union**: `ContractErrorCode` (exported since before 1.2.0) gains 16 entries (the 14 new custom errors plus the standard `Error` and `Panic`), so an exhaustive `switch`/`never` check over it needs the new cases. `IntegrityIssueCode` is new in this release, so it has nothing to migrate from 1.2.0.
- New helpers that did not exist in 1.2.0 (`aggregateReadingsByDay`, `getDailyEnergy`, `checkProjectIntegrity`, `evaluateProjectIntegrity`, `integrityAlerts`, `UnresolvedAttestation`, the active-attestation helpers) have nothing to migrate from. Note for anyone who consumed an earlier pre-release build of 1.3.0 from source: `UnresolvedAttestation.energyWh` is `string | null` (handle `null`, which only occurs for input passed without `energyWh`) and its period fields are required.
- `checkProjectIntegrity(sdk.read, ...)` on a v1 registry behind a Nethermind-style node ("VM execution error.", data "revert") throws the raw ethers `CALL_EXCEPTION` instead of reporting `watcherSuspended: undefined`; pass a reader without `isWatcherSuspended` (README, "Integrity monitor", item 9).

### Added

#### Registry v2 support

- **Two-step ownership helpers**: `sdk.watchers.acceptWatcherOwnership(watcherId)` and `sdk.energyTypes.acceptEnergyTypeAdmin()` (plus `estimateAcceptWatcherOwnershipGas` / `estimateAcceptEnergyTypeAdminGas`), and the views `sdk.read.getPendingWatcherOwner(watcherId)` and `sdk.read.getPendingEnergyTypeAdmin()`.
- **Two-step project transfer** (replaces `transferProject`, see "Upgrading from 1.2.0"): `sdk.projects.proposeProjectTransfer(projectId, toWatcherId)` (source watcher owner), `acceptProjectTransfer(projectId, expectedToWatcherId)` (target watcher owner; reverts `ProposalTargetMismatch` if the pending target changed), `cancelProjectTransfer(projectId)` (source owner), their `estimate*Gas` variants, the view `sdk.read.getPendingProjectTransfer(projectId)` (`PendingProjectTransfer` type), `EnergyQuery.getPendingProjectTransfer(projectId)` (subgraph `Project.pendingTransferTo` / `pendingTransferProposer`, plus a computed `stale` flag; `SubgraphProjectPendingTransfer` type), the `ProjectTransferProposed` / `ProjectTransferCancelled` event types in `RegistryV2Events`, and the error codes `NoPendingProjectTransfer`, `StaleProjectTransfer`, `ProposalTargetMismatch` with descriptions. The README tells the accepting owner to review the project's attesters right after accepting.
- **Transaction hooks** (opt-in, defaults unchanged): `tx.onTransactionSent(txHash)` is called with each transaction hash before the receipt wait (errors it throws are ignored), and `tx.receiptTimeoutMs` bounds each receipt wait; on timeout the write throws `ReceiptTimeoutError` (new export, a `TransactionError` with `txHash` and `timeoutMs`) whose message says the transaction may still be mined. A receipt timeout is never retried. Both apply to every write, `sdk.attestations` included. `retryCount` stays `0` by default (a retry can re-broadcast).
- **Per-call write options** (additive, existing calls unchanged): every write method (`sdk.watchers`, `sdk.projects` including `proposeProjectTransfer` / `acceptProjectTransfer` / `cancelProjectTransfer`, `sdk.attesters`, `sdk.energyTypes`, and the `sdk.attestations` writes) takes an optional last argument `options?: WriteOptions` (`{ onTransactionSent?, receiptTimeoutMs? }`, new exported type) that replaces the SDK-level `tx` value of each field it sets for that call only, so the hook can tell which call sent a hash. Same rules as the SDK-level hooks: once per broadcast (both transactions of `overwriteAttestation`), errors ignored, `receiptTimeoutMs` an integer from 1 to 2147483647 (else `ConfigurationError` before anything is sent), a receipt timeout never retried. `estimate*Gas` methods are unchanged and take no options.
- **Watcher suspension**: `sdk.watchers.suspendWatcher(watcherId, reason)` and `unsuspendWatcher(watcherId)` (registry owner only; plus gas estimates), `sdk.read.isWatcherSuspended(watcherId, blockTag?)`, and `EnergyQuery.getWatcherSuspension(watcherId)` (needs a subgraph deployment with v2 support).
- **Attestation records and project context**: `sdk.read.getAttestationRecord(uid)` (`{ toTimestamp, energyWh, exists }`), `sdk.read.hasAttestationRecord(uid)`, `sdk.read.getProjectContext(projectId)` (`{ registered, watcherId, energyType }`), with the `AttestationRecord` and `ProjectContext` types.
- **Event decoding**: `decodeRegistryEvent(log)` (any registry event, `null` for anything else), the `RegistryV2Events` argument types for `WatcherSuspended`, `WatcherUnsuspended`, `WatcherOwnershipTransferStarted`, `EnergyTypeAdminTransferStarted`, `ProjectTransferProposed` and `ProjectTransferCancelled`, and the `ENERGY_REGISTRY_ABI` export.
- **Opt-in suspension in subgraph queries**: `WatcherFilters.includeSuspension` / `suspended`, `getWatcher(id, { includeSuspension })`, `ProjectFilters.includeWatcherSuspension` and `getProject(id, { includeWatcherSuspension })` (default selections are unchanged, so older subgraph deployments keep working); `isSubgraphMissingSuspensionFields(error)` classifier; `SubgraphWatcherSuspension.suspensionsTruncated`.
- **Error class and aggregation details**: `SubgraphSuspensionFieldsMissingError` (the error the opt-in suspension calls throw on an old subgraph; recognised by `isSubgraphMissingSuspensionFields`); `UnresolvedAttestation` entries carry `fromTimestamp` / `toTimestamp` (required `string` fields) and `energyWh: string | null` (`null` = unknown, for attestations given without `energyWh`; subgraph data always carries it); `aggregateReadingsByDay` accepts a missing `energyWh` (reported as unknown, never as 0) and throws `ConfigurationError` on malformed numbers (`energyWh`, including whitespace-only and negative values, only where it is reported); `getDailyEnergy` validates `timeZone` / `dayAssignment` before downloading; `isSubgraphMissingSuspensionFields` also matches by error name; optional `dayAssignment: "start" | "midpoint"` (default unchanged) on `aggregateReadingsByDay` and `getDailyEnergy`.
- **`isMissingFunctionRevert(error)`** (exported): classifies an ethers `CALL_EXCEPTION` as "function missing on a v1 registry" only for a genuine empty revert, never for rate limits, timeouts or recognised pruned-state errors.
- **Typed errors**: `ContractErrorCode` entries for the 14 new custom errors (`EnergyTypeAlreadyRegistered`, `EnergyValueTooLarge`, `ZeroAddress`, `UnauthorizedPendingWatcherOwner`, `UnauthorizedPendingEnergyTypeAdmin`, `WatcherIsSuspended`, `WatcherNotSuspended`, `InvalidPeriod`, `ZeroAttestationUid`, `AttestationRecordExists`, `ReplacementUidEqualsOld`, `NoPendingProjectTransfer`, `StaleProjectTransfer`, `ProposalTargetMismatch`) and for the standard `Error` and `Panic` (produced by `decodeRevertData` only), a plain-language `ContractRevertError.description` for all 14 new custom errors (`Error`, `Panic` and every other error have none) and `describeContractError()`. `ContractRevertError.message` is unchanged.
- **Suspension-aware integrity check**: when the reader exposes `isWatcherSuspended` (`sdk.read` does), `checkProjectIntegrity` reads the flag at the same pinned block and returns `report.watcherSuspended` plus an informational `WATCHER_SUSPENDED` issue (new member of `IntegrityIssueCode`). It never makes `ok` false and `integrityAlerts` omits it. On a v1 registry (recognised by the exported classifier `isMissingFunctionRevert`: the node's own error text contains "revert", or the data is `0x`) or a reader without the method it stays `undefined`; any other error is rethrown. `OnChainTotalsReader.isWatcherSuspended` is optional, so custom readers keep compiling.
- **`TransactionError.txHash`** (new optional field): the last transaction hash the SDK received from the node for the call (for example when a timeout hits while waiting for the receipt), so callers can look it up. `undefined` means the SDK never received a hash; it does not prove nothing was broadcast. `ContractRevertError` has the same optional `txHash` (a broadcast transaction that reverted, or an earlier retry attempt). `overwriteAttestation` is two transactions: if the revoke fails, the error carries the revoke's hash, not the replacement's uid or hash (documented recovery in the README). Set by `sdk.attestations` writes and by the registry writes that go through the shared sender (with `retryCount > 0` an earlier attempt's hash is kept if a later one fails before sending). Retry semantics are unchanged (default `0`; the README documents that a retry can re-broadcast).
- **Page-size validation**: `EnergyQuery` paged methods (`getWatchers`, `getProjects`, `getAttestations`, `getActiveAttestations` and the `iterate*` helpers) throw `ConfigurationError` for `first` above 999 (they request `first + 1` rows and The Graph serves at most 1000), instead of failing at the gateway; `getDailySnapshots`, `getProjectAttesters` and `getWatcherAttesters` accept up to 1000. Valid input sends byte-identical queries.
- **Exported types**: `TxFeeConfig`, `WriteOptions`, `SubgraphWatcherAttesterSummary` and `SubgraphOwnershipTransferSummary`.
- **Raw revert decoding**: `decodeRevertData(data)` (revert data from a Safe simulation, `eth_call` or a tracer to a typed `ContractRevertError`; also decodes `Error(string)` and `Panic(uint256)`; `ContractRevertError.matchedSources` lists every ABI that matched) and the `ENERGY_ATTESTATION_RESOLVER_ABI` export.
- README: compatibility matrix (SDK 1.3.0 and registry v2, what works against a v1 proxy), a "Registry v2" usage section, a feature-by-feature fit-check table, a pointer to the core repository's off-chain UID rule for indexers, and a runnable `examples/registry-v2.ts` (type-checked by `npm run typecheck`), and `npm run check:docs`, which type-checks every `typescript` block of the README (also run by `typecheck` and CI) so the documentation cannot drift. The docs now also cover: Subgraph URLs (which networks resolve a default, what a v2-schema deployment needs), the suspension and global-totals rule with a reconciliation recipe, every subgraph entity shape, the integrity monitor (key-less reader, `OnChainTotalsReader`, report shapes, errors, Nethermind handling), id numeric types, the `overwriteAttestation` failure semantics, event and revert decoding.

#### Also in this release (developed before the registry v2 support)

- **`getActiveAttestations` / `iterateActiveAttestations`** — attestations with `replaced: false` forced, so totals do not double count replaced periods. Standalone `filterActiveAttestations` / `isActiveAttestation` for lists already in memory.
- **`aggregateReadingsByDay` and `EnergyQuery.getDailyEnergy`** — aggregate attestation `readings` into calendar days of any IANA time zone (e.g. `America/Bogota`), using reading `i` start = `from + i * (to - from) / n`. Attestations with energy but no readings are reported in `unresolved` instead of being spread uniformly. Helpers `readingStartTimestamp`, `timestampToDate`, `timestampToUtcDate`.
- **`EnergyQuery.checkProjectIntegrity` / `evaluateProjectIntegrity`** — compares subgraph project totals, the sum of active attestations and of their readings, and `lastToTimestamp` with the on-chain registry accumulators; flags attestations with empty or inconsistent `readings`. It reads the subgraph's `_meta` block `N`, queries the subgraph pinned to `N` and reads the registry at the same block (`blockTag` is now an optional last argument of `sdk.read.getTotalGeneratedEnergy`, `getTotalConsumedEnergy` and `getProjectLastTimestamp`), so a lagging indexer does not cause false mismatches. If the pinned reads fail (non-archive RPC, gateway indexer below `N`) it retries once at `N - 10`, then falls back to un-pinned reads and returns `inconclusive: true` with an informational `PINNED_READ_UNAVAILABLE` issue (its message carries a fixed label for the reason) instead of throwing, but only for recognised pin-unavailable errors (`missing trie node`, `header not found`, `unknown block`, `block N not found` (also `#N`, `0xHASH`, `number N`, `with number/hash X`, optionally `is`/`was`), `does not have access to archive state`, `no state available for block`, `historical state ... is not available / not available / unavailable / pruned`, `state at block X (is|has been) pruned|not available`, `block N (is|has been) pruned`; from the subgraph: `has only indexed up to block`, `data for block number N is therefore not yet available`, `indexer (is|fell|is running) behind` (not followed by `on ...`); the message carries a fixed label, never the error text); every other error is rethrown. New members of the `IntegrityIssueCode` union: `SUBGRAPH_INDEXING_ERRORS` and `PINNED_READ_UNAVAILABLE`. `ok` ignores `PINNED_READ_UNAVAILABLE`. Alert rule: `integrityAlerts(report)` (always `PROJECT_NOT_FOUND`, `SUBGRAPH_INDEXING_ERRORS` and per-attestation readings issues; the value mismatches only when `!inconclusive`; never `PINNED_READ_UNAVAILABLE`), plus an alert when `inconclusive` persists for N consecutive runs. The report includes `subgraphBlock` and `hasIndexingErrors`.
- **`iterateActiveAttestations` pages with a keyset cursor** (`fromTimestamp_gt` per project; without `projectId` it walks the projects by `id_gt`, or `projectIds` in the order given (project `id` order is string order), then pages each project, so the result is grouped by project and chronological only inside a project, not globally; a custom `orderBy`/`orderDirection` falls back to `skip`, which is not safe against mid-scan replacements) instead of `skip`: a replacement landing mid-scan cannot skip live rows and The Graph's 5000 `skip` cap no longer applies. `getDailyEnergy(projectId, { dateFrom, dateTo })` only downloads attestations overlapping the window (one day margin for time zone edges).
- **`DAILY_SNAPSHOT_TIME_ZONE`** and documentation: the subgraph `DailyEnergySnapshot` buckets (SDK type `SubgraphDailySnapshot`) are UTC days, not local days.
- **Replacement pre-flight** now also checks that the replacement targets the same project as the original (the resolver reverts with `ReplacementProjectMismatch`).

### Changed

- **`getEnergyTypes()` no longer truncates and is numerically sorted**: it asks for up to 256 energy type entities (was 50; ids are 1-255, the extra row is a margin) and sorts them by numeric id (the subgraph orders ids as strings). Removed types are still returned with `registered: false`.
- **Semantics of two existing calls on a v2 registry** (their signatures are unchanged): `watchers.transferWatcherOwnership` and `energyTypes.transferEnergyTypeAdmin` now only _propose_; the proposed address must call the matching accept helper. Against a v1 registry they still transfer in one step.
- `registerEnergyType` and `createProject` JSDoc document the new v2 reverts (`EnergyTypeAlreadyRegistered`, `WatcherIsSuspended`).
- `getActiveAttestations`, `getDailyEnergy` and the other per-project queries are documented as **not** filtered by suspension: suspension never alters history, and protocol-wide figures (computed by the subgraph, not on-chain) are what exclude suspended watchers.

- **Behavior change: stricter `EnergyQuery` configuration checks.** The constructor now throws `ConfigurationError` when (a) `subgraphUrl` embeds credentials (`user:pass@`), (b) `subgraphUrl` is an absolute URL with a scheme other than http(s) (scheme-relative `//host` and backslash forms such as `/\\host` are checked as potentially plain http, after the same normalization as the WHATWG URL parser: leading/trailing control characters and spaces and embedded tab/CR/LF are removed first), or (c) an `apiKey` would be sent over plain `http://` to a **public** host, or the key contains whitespace or control characters. 1.2.0 accepted all of these. Plain `http` with an `apiKey` is still accepted for loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`, `0.0.0.0`), RFC1918 ranges, single-label hostnames (docker service names) and `host.docker.internal`. Relative and other non-absolute strings are accepted as before.
- Request errors no longer attach the raw transport/provider error as `cause` (it can embed the URL or key); the SDK's own redacted error is thrown instead, but keep a safe error code (`ECONNREFUSED`, `ETIMEDOUT`, `UND_ERR_*`, `ABORTED`) in the message and as `error.code`; the message has the key and endpoint redacted on a best-effort basis (raw, percent-encoded, normalized and case-insensitive forms). A non-JSON response yields a clear error.

### Removed

- `sdk.projects.transferProject` and `estimateTransferProjectGas` (the v2 registry has no `transferProject`; see "Upgrading from 1.2.0").
- The `EnergyRevoked` event from the SDK's registry ABI (it was never emitted by any registry version). `ENERGY_REGISTRY_ABI` itself is new in this release (see Added), so nothing exported in 1.2.0 changes.

### Fixed

- Docs: `sdk.read.getProjectType` is the derived direction (`0` generator, `1` consumer), not the energy type id; the `InvalidEnergyType` / `EnergyTypeNotRegistered` rows of the error table now match the contract.

### Security

- `SECURITY.md`: how to report a vulnerability privately.
- Dev tooling updated within semver ranges and `ws` overridden: `npm audit` reports 0 vulnerabilities. The `ws` override applies only to installs of this repository; consumers get whatever `ws` their own install of `ethers` resolves (ethers 6.17 pins 8.21.0), unless they add their own override or pass their own provider. The SDK itself only uses `JsonRpcProvider` over HTTP unless you supply a WebSocket provider. The published package has no runtime dependencies.

### Notes

- Replacement attestations indexed by a subgraph version that did not decode `EnergyReplaced.newReadings` have `readings: []`. Use `checkProjectIntegrity` to detect them; they are fixed once the subgraph is redeployed with the readings mapping. Whether a given current default deployment is such a build is not stated by the core documentation; the README ("Subgraph URLs") says how to detect it.

---

## [1.2.0] - 2026-10-23

### Added

- **`projectIds` filter on `AttestationFilters`** — query the attestations of several projects (e.g. every project of a watcher) in one request instead of one request per project. Maps to the subgraph's `project_in`.
- **`getProjectAttesters` accepts an array of project ids** — one request (`project_in`) for the attesters of several projects.
- **`DailySnapshotFilters.projectId` is optional** — omit it to get every project's snapshots in one paginated query, for protocol-wide charts. The query already worked without it at runtime; only the type required it.

### Fixed

- **Amoy default RPC** — `rpc-amoy.polygon.technology` no longer resolves (DNS NXDOMAIN), so `Network.AMOY` without an explicit `rpcUrl` could not connect. The default is now `polygon-amoy-bor-rpc.publicnode.com`, the same provider already used for Polygon mainnet.

### Changed

- **`ethers` peer dependency raised to `^6.17.0`** — ethers 6.16 pulls a `ws` release with two high-severity advisories (GHSA-58qx-3vcg-4xpx, GHSA-96hv-2xvq-fx4p); 6.17 ships the fixed `ws`.
- **Tooling updated to the latest stable releases** — vitest 5, tsup 9, TypeScript 6.0, ESLint 10.13, typescript-eslint 8.72, Prettier 3.9. `npm audit` reports 0 vulnerabilities. CI now runs on Node 22 (at that release vitest 5 required Node ≥ 22.12; today's development range is `^22.18 || ^24.11 || >=26`, see CONTRIBUTING); the published package still supports Node ≥ 18.

---

## [1.1.1] - 2026-04-07

### Added

- **`sdk.energyTypes` module** — new `EnergyTypeModule` exposed as `sdk.energyTypes` with `registerEnergyType`, `removeEnergyType`, and `transferEnergyTypeAdmin` write methods plus gas estimate variants for each. Energy type admins can now manage types entirely through the SDK.
- **`sdk.read.getOwner()` / `getPendingOwner()`** — exposes the registry's `Ownable2Step` governance state. Useful for admin UIs and governance dashboards.
- **`sdk.read.getWatcherStats(watcherId)`** — convenience aggregate that returns watcher metadata, `totalGenerated`, and `totalConsumed` in a single call (mirrors the existing `getProjectStats`). New `WatcherStats` type exported from the package.
- **`toTimestamp_gte` / `toTimestamp_lte` filters on `AttestationFilters`** — allows querying attestations by when a period _ends_, complementing the existing `fromTimestamp` range filters.
- **`energyTypeId` filter on `AttestationFilters`** — filter attestations by energy source type (use `"0"` for consumer attestations), consistent with the equivalent filter already available on `ProjectFilters`.
- **`EnergyQuery.iterateDailySnapshots(filters)`** — async generator that pages through daily energy snapshots for large date ranges, consistent with `iterateWatchers`, `iterateProjects`, and `iterateAttestations`.

### Changed

- **`createWatcher` result includes `name`** — `CreateWatcherResult` now echoes back the watcher name alongside `watcherId` and `txHash`. Callers no longer need to track the name separately.
- **`createProject` result includes `name` and `energyType`** — `CreateProjectResult` now echoes back both input fields alongside `projectId` and `txHash`.

---

## [1.1.0] - 2026-04-06

### Added

- **Pre-flight validation for negative readings** — `attest`, `overwriteAttestation`, and `attestBatch` now throw `ConfigurationError` immediately if any value in `readings` is negative, instead of silently encoding it as a huge `uint256`.
- **Pre-flight validation for timestamp overflow** — throws `ConfigurationError` before sending when `fromTimestamp + readingCount × readingIntervalMinutes × 60` would exceed `uint64` max, surfacing the issue without spending gas.
- **Expanded test coverage** — new tests for all previously untested contract revert paths across `AttestationModule`, `AttestZeroPeriod`, `AttestBatch`, `AttestRevoke`, `ProjectModule`, and `AttesterModule`; ABI event round-trip tests for all 22 registry contract events.

### Fixed

- **MetaMask `eth_maxPriorityFeePerGas` warnings** — the SDK no longer calls `provider.getFeeData()`, which internally triggered this unsupported RPC method on Celo and caused noisy wallet console warnings. Fee data is now fetched via direct RPC calls (`eth_getBlockByNumber` for EIP-1559 networks, `eth_gasPrice` for legacy).
- **`createProject` rejecting consumer projects** — `EnergyType.CONSUMER` (value `0`) was incorrectly blocked by the SDK's pre-flight energy type check. The contract always allows `energyType = 0` without a registration check, and the SDK now matches this behaviour.

### Changed

- **`gasStrategy` added to `NetworkConfig` and `SDKContext`** — all built-in networks are configured as `"eip1559"`. A `"legacy"` strategy is available for future networks that do not support EIP-1559.
- **`AttestParams.fromTimestamp` widened to `number | bigint`** — accepts `bigint` in addition to `number` for greater precision when working with timestamps near `uint64` boundaries.

---

## [1.0.0] - 2026-04-01

### Changed

- **Updated Celo Mainnet contract addresses** — `EnergyRegistry` proxy (`0xA5B5f895091d79d1f099531cDB8cb896F17ec4C1`), `EnergyAttestationResolver` (`0x5d2f202cAE2D321C5f595baaE359956c3a9Ff02D`), and schema UID (`0xb9c136082a935b39c6e276ea137ac489bdc090aac17a116347c7ea90442ef7e0`) following fresh mainnet deployment.
- **Updated Polygon Mainnet contract addresses** — same registry, resolver, and schema UID as Celo above, reflecting new mainnet deployment.
- **Updated Polygon default RPC** — switched from `polygon-rpc.com` (deprecated) to `polygon-bor-rpc.publicnode.com`.

---

## [0.4.1] - 2026-03-31

### Added

- **Async pagination helpers** — `iterateWatchers`, `iterateProjects`, and `iterateAttestations` on `EnergyQuery` for cursor-based iteration over large result sets.
- **`sdk.network` property** — exposed on the `EnergySDK` instance for downstream inspection.
- **`retryCount` / `retryDelayMs` on `TxFeeConfig`** — configurable retry behaviour for transaction submission.
- **`utils/events`** — internal event parsing utilities, now covered by tests.
- **`utils/transaction`** — internal transaction helpers, now covered by tests.
- **Extended test coverage** — `EnergyQuery`, `EnergySDK` init, event utils, and transaction utils all gain dedicated test suites.

### Changed

- **`EnergyQuery` list methods** return `PageResult<T>` with cursor metadata instead of bare arrays.
- **`ReadModule` numeric normalisation** — all contract numeric outputs (IDs, totals, timestamps, arrays) are consistently normalised to `bigint` (small bounded values such as energy type ids and reading counts stay `number`; see the README, "Numeric types of ids").
- **Network preflight resilience** — `EnergySDK.fromPrivateKey` and `fromSigner` now wrap `provider.getNetwork()` in a timeout and treat DNS / connection failures as recoverable during chain-ID validation.

### Fixed

- **`estimateOverwriteAttestationGas`** — fixed fallback logic that could produce mixed-type runtime errors when revoke gas estimation fails.

---

## [0.2.0] - 2026-03-31

### Added

- **UUPS upgradeable registry** — `EnergyRegistry` is now deployed behind an ERC-1967 UUPS proxy. The proxy address is permanent across all future contract upgrades.
- **New Amoy deployment** — Updated registry proxy address (`0x059D4655941204cf6aaC1cF578Aa9dc5D3ed6B39`) and schema UID (`0x4673141c77c3d54962edf6ef7f25a0c62656f9bd08138b4c4f9561413c235435`) for Polygon Amoy testnet.
- **Expanded `ContractErrorCode`** — Added `InvalidInitialization`, `UUPSUnauthorizedCallContext`, and `ERC1967InvalidImplementation` for proxy-related revert handling.
- **Full contract error reference** — README now documents all ~30 revert errors from the registry and resolver with source and meaning.
- **`ConfigurationError` conditions reference** — README documents every pre-transaction validation that throws before spending gas (invalid addresses, missing provider, chain ID mismatch, `attestZeroPeriod` prerequisites, `overwriteAttestation` pre-checks).
- **`fromSigner` requirements documented** — Signer must have an attached provider; chain ID is validated against the configured network at init time.
- **README badges** — npm version, downloads, CI status, license, Node and ethers peer dep badges.
- **CI workflow** — Lint, typecheck, test, and build run on every push to `main` and on all pull requests.

### Changed

- `registryAddress` in all SDK config types now explicitly refers to the **proxy** address, not the implementation address.

---

## [0.1.0] - 2026-01-01

### Added

- Initial release.
- `EnergySDK.fromPrivateKey` and `EnergySDK.fromSigner` initialization.
- `sdk.watchers` — `createWatcher`, `transferWatcherOwnership` and gas estimates.
- `sdk.projects` — `createProject`, `deregisterProject`, `transferProject`, `setProjectMetadataURI` and gas estimates.
- `sdk.attesters` — `addAttester`, `removeAttester`, `addAttesters`, `removeAttesters`, `addWatcherAttester`, `removeWatcherAttester` and gas estimates.
- `sdk.attestations` — `attest`, `overwriteAttestation`, `attestBatch`, `attestZeroPeriod`, `revokeAttestation` and gas estimates.
- `sdk.read` — full set of view methods for on-chain state queries.
- `EnergyQuery` — standalone GraphQL client for The Graph subgraph (watchers, projects, attestations, daily snapshots, attesters).
- `EnergyType`, `Interval`, `ContractErrorCode` enums.
- Utility exports: `encodeAttestationData`, `decodeAttestationData`, `computeToTimestamp`, `sumReadings`, `ATTESTATION_SCHEMA`, `ENERGY_TYPE_NAMES`, `CHAIN_IDS`.
- Support for Celo mainnet, Polygon mainnet, and Polygon Amoy testnet.
- EIP-1559 fee policy with configurable `minPriorityFeeGwei` and `maxFeeMultiplier`.
