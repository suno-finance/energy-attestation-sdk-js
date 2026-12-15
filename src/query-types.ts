import type { Network } from "./types.js";

// ---------------------------------------------------------------------------
// EnergyQuery config
// ---------------------------------------------------------------------------

export interface EnergyQueryConfig {
  /** Target network — determines the default subgraph URL */
  network: Network;
  /**
   * The Graph subgraph endpoint URL.
   * Auto-resolved from the network config when available.
   * Required for networks without a pre-configured subgraph.
   */
  subgraphUrl?: string;
  /**
   * Your personal API key from The Graph Studio (thegraph.com/studio → API Keys).
   * Required to query the Energy Attestation subgraphs.
   * Each developer uses their own free key — the subgraphs are shared infrastructure.
   */
  apiKey?: string;
}

// ---------------------------------------------------------------------------
// Subgraph entity types
//
// GraphQL `BigInt` fields are serialized as `string` to avoid JavaScript
// precision loss. Convert with `BigInt(value)` when arithmetic is needed.
// ---------------------------------------------------------------------------

export interface SubgraphProtocol {
  totalWatchers: number;
  totalProjects: number;
  totalAttestations: number;
  /** Accumulated watt-hours generated across all projects */
  totalGeneratedWh: string;
  /** Accumulated watt-hours consumed across all projects */
  totalConsumedWh: string;
  energyTypeAdmin: string;
}

export interface SubgraphEnergyType {
  /** uint8 energy type ID as string (e.g. "1" for solar_pv) */
  id: string;
  name: string;
  registered: boolean;
  totalGeneratedWh: string;
}

export interface SubgraphWatcher {
  /** watcherId as string */
  id: string;
  /**
   * Suspension fields: present ONLY when the call was made with `includeSuspension: true`
   * (they exist only on subgraph deployments with registry v2 support).
   * `true` between `WatcherSuspended` and `WatcherUnsuspended`.
   */
  suspended?: boolean;
  /** Reason of the current suspension (`null` when not suspended). Opt-in, see `suspended`. */
  suspendedReason?: string | null;
  /** Block timestamp of the current suspension (`null` when not suspended). Opt-in. */
  suspendedAt?: string | null;
  name: string;
  owner: string;
  registered: boolean;
  totalGeneratedWh: string;
  totalConsumedWh: string;
  projectCount: number;
  /** Unix timestamp as string */
  createdAt: string;
  createdAtBlock: string;
}

export interface SubgraphWatcherDetail extends SubgraphWatcher {
  projects: SubgraphProjectSummary[];
  watcherAttesters: SubgraphWatcherAttesterSummary[];
  ownershipHistory: SubgraphOwnershipTransferSummary[];
}

export interface SubgraphProjectSummary {
  id: string;
  name: string;
  registered: boolean;
  totalGeneratedWh: string;
  totalConsumedWh: string;
  lastToTimestamp: string;
  metadataURI: string | null;
  attestationCount: number;
  energyType: { id: string; name: string } | null;
}

export interface SubgraphWatcherAttesterSummary {
  id: string;
  attester: string;
  active: boolean;
  addedAt: string;
  addedAtBlock: string;
}

export interface SubgraphOwnershipTransferSummary {
  id: string;
  previousOwner: string;
  newOwner: string;
  timestamp: string;
  blockNumber: string;
  txHash: string;
}

export interface SubgraphProject {
  /** projectId as string */
  id: string;
  name: string;
  registered: boolean;
  totalGeneratedWh: string;
  totalConsumedWh: string;
  /** Unix timestamp of the latest attestation period end */
  lastToTimestamp: string;
  metadataURI: string | null;
  attestationCount: number;
  /** Unix timestamp as string */
  createdAt: string;
  createdAtBlock: string;
  /**
   * `suspended` is present only when the call was made with `includeWatcherSuspension: true`
   * (subgraph deployments with registry v2 support only).
   */
  watcher: { id: string; name: string; suspended?: boolean };
  /** null = consumer project */
  energyType: { id: string; name: string } | null;
}

/**
 * Pending two-step project transfer of a project, as indexed by a subgraph with registry v2
 * support (see `EnergyQuery.getPendingProjectTransfer`).
 */
export interface SubgraphProjectPendingTransfer {
  /** projectId as string */
  id: string;
  /** The project's current (source) watcher and its owner. */
  watcher: { id: string; name: string; owner: string };
  /** Target watcher of the pending `proposeProjectTransfer`; `null` when none is pending. */
  pendingTransferTo: { id: string; name: string } | null;
  /** Address that proposed it; `null` when none is pending. */
  pendingTransferProposer: string | null;
  /**
   * `true` when a proposal is pending and its proposer is not the current watcher owner: the
   * chain rejects the accept with `StaleProjectTransfer`. It does not look at registration: a
   * pending proposal on a deregistered project is not `stale`, yet its accept reverts with
   * `ProjectNotRegistered` (check `getProject(id)` → `registered`).
   */
  stale: boolean;
}

export interface SubgraphEnergyAttestation {
  /** EAS attestation UID (bytes32 hex) */
  id: string;
  /** Unix timestamp of period start */
  fromTimestamp: string;
  /** Unix timestamp of period end */
  toTimestamp: string;
  /** Total energy in watt-hours */
  energyWh: string;
  attester: string;
  metadataURI: string | null;
  /**
   * Individual readings in watt-hours (each as string). Reading `i` starts at
   * `fromTimestamp + i * (toTimestamp - fromTimestamp) / readings.length`.
   * Empty on attestations indexed by a subgraph version that did not decode
   * the readings of a replacement: see `checkProjectIntegrity`.
   */
  readings: string[];
  /**
   * `true` when a later attestation replaced this one. A replaced attestation
   * stays in the subgraph but its energy is superseded: exclude it from totals
   * (`getActiveAttestations`, or `replaced: false`).
   */
  replaced: boolean;
  /** The attestation that superseded this one (set when `replaced`) */
  replacedBy: { id: string } | null;
  /** The attestation this one supersedes (set on replacements) */
  replaces: { id: string } | null;
  blockTimestamp: string;
  blockNumber: string;
  txHash: string;
  project: { id: string; name: string };
  energyType: { id: string; name: string } | null;
}

/**
 * Daily energy bucket. Days are **UTC** calendar days (see
 * `DAILY_SNAPSHOT_TIME_ZONE`), not local days; for a local-day series use
 * `EnergyQuery.getDailyEnergy` / `aggregateReadingsByDay`.
 */
export interface SubgraphDailySnapshot {
  /** Format: "{projectId}-{YYYY-MM-DD}" */
  id: string;
  /** UTC date in YYYY-MM-DD format */
  date: string;
  /** Unix timestamp of day start */
  timestamp: string;
  generatedWh: string;
  consumedWh: string;
  attestationCount: number;
  project: { id: string; name: string };
}

export interface SubgraphProjectAttester {
  /** Format: "{projectId}-{attesterAddress}" */
  id: string;
  attester: string;
  active: boolean;
  addedAt: string;
  addedAtBlock: string;
  project: { id: string; name: string };
}

export interface SubgraphWatcherAttester {
  /** Format: "{watcherId}-{attesterAddress}" */
  id: string;
  attester: string;
  active: boolean;
  addedAt: string;
  addedAtBlock: string;
  watcher: { id: string; name: string };
}

export interface SubgraphWatcherOwnershipTransfer {
  /** Format: "{txHash}-{logIndex}" */
  id: string;
  previousOwner: string;
  newOwner: string;
  timestamp: string;
  blockNumber: string;
  txHash: string;
  watcher: { id: string; name: string };
}

/** One suspension episode of a watcher (subgraph with registry v2 support). */
export interface SubgraphWatcherSuspensionEpisode {
  /** Format: "{txHash}-{logIndex}" of the `WatcherSuspended` event */
  id: string;
  reason: string;
  suspendedAt: string;
  suspendedAtBlock: string;
  suspendedTxHash: string;
  /** `null` while the suspension is active */
  unsuspendedAt: string | null;
  unsuspendedAtBlock: string | null;
  unsuspendedTxHash: string | null;
}

/**
 * Suspension and pending-ownership state of a watcher, as indexed by a subgraph with
 * registry v2 support (see `EnergyQuery.getWatcherSuspension`).
 */
export interface SubgraphWatcherSuspension {
  id: string;
  /** `true` between `WatcherSuspended` and `WatcherUnsuspended`. */
  suspended: boolean;
  /** Reason of the current suspension; `null` when not suspended. */
  suspendedReason: string | null;
  /** Block timestamp of the current suspension; `null` when not suspended. */
  suspendedAt: string | null;
  /** Owner proposed by `transferWatcherOwnership`; `null` when no proposal is open. */
  pendingOwner: string | null;
  /** Suspension episodes, oldest first, at most 100 (see `suspensionsTruncated`). */
  suspensions: SubgraphWatcherSuspensionEpisode[];
  /** `true` when the watcher has more than 100 episodes and `suspensions` holds only the oldest 100. */
  suspensionsTruncated: boolean;
}

// ---------------------------------------------------------------------------
// Query filter types
// ---------------------------------------------------------------------------

export interface WatcherFilters {
  /**
   * Page size. Default: 100. Max: 999 (the SDK requests `first + 1` rows to compute `hasMore` and
   * The Graph serves at most 1000 per request); larger values throw `ConfigurationError`. `0` is
   * allowed by `getWatchers` (empty page); `iterateWatchers` needs at least 1.
   */
  first?: number;
  /** Results to skip for pagination. Default: 0. */
  skip?: number;
  orderBy?: "createdAt" | "totalGeneratedWh" | "totalConsumedWh" | "projectCount";
  orderDirection?: "asc" | "desc";
  /** Filter by registration status */
  registered?: boolean;
  /** Filter by owner address */
  owner?: string;
  /**
   * Filter by suspension state (`true` = currently suspended). Needs a subgraph deployment with
   * registry v2 support; older ones fail with the "predates registry v2" error.
   */
  suspended?: boolean;
  /**
   * Also select `suspended`, `suspendedReason` and `suspendedAt` on each watcher. Opt-in because
   * those fields do not exist on older subgraph deployments (the query would fail there with the
   * "predates registry v2" error). Implied by `suspended`.
   */
  includeSuspension?: boolean;
}

export interface ProjectFilters {
  /** Page size. Default: 100. Max: 999, at least 1 for `iterateProjects` (see `WatcherFilters.first`). */
  first?: number;
  skip?: number;
  /**
   * Also select `watcher.suspended`. Opt-in: the field exists only on subgraph deployments with
   * registry v2 support (older ones fail with the "predates registry v2" error).
   */
  includeWatcherSuspension?: boolean;
  orderBy?: "createdAt" | "totalGeneratedWh" | "totalConsumedWh" | "attestationCount";
  orderDirection?: "asc" | "desc";
  /** Filter by watcher ID */
  watcherId?: string;
  /**
   * Filter by energy type ID.
   * Use "0" for consumer projects.
   * Use the numeric string ("1", "2", …) for generator types.
   */
  energyTypeId?: string;
  /** Filter by registration status */
  registered?: boolean;
}

export interface AttestationFilters {
  /**
   * Page size. Default: 100. Max: 999, at least 1 for `iterateAttestations` and
   * `iterateActiveAttestations` (see `WatcherFilters.first`).
   */
  first?: number;
  skip?: number;
  orderBy?: "fromTimestamp" | "blockTimestamp" | "energyWh";
  orderDirection?: "asc" | "desc";
  /** Filter by project ID */
  projectId?: string;
  /**
   * Filter by several project IDs in one query (e.g. every project of a
   * watcher). Ignored when `projectId` is set.
   */
  projectIds?: string[];
  /** Filter by attester address */
  attester?: string;
  /**
   * Filter by replacement status. Omitted = both replaced and active, so
   * summing the result double counts replaced periods. Use `false` (or
   * `getActiveAttestations`) to get only active attestations.
   */
  replaced?: boolean;
  /** Minimum fromTimestamp in Unix seconds (as string) */
  fromTimestamp_gte?: string;
  /** Maximum fromTimestamp in Unix seconds (as string) */
  fromTimestamp_lte?: string;
  /** Minimum toTimestamp in Unix seconds (as string) */
  toTimestamp_gte?: string;
  /** Maximum toTimestamp in Unix seconds (as string) */
  toTimestamp_lte?: string;
  /**
   * Filter by energy type ID.
   * Use "0" for consumer attestations.
   * Use the numeric string ("1", "2", …) for generator types.
   */
  energyTypeId?: string;
}

export interface DailySnapshotFilters {
  /**
   * Project ID to query snapshots for. Omit it to get every project's
   * snapshots in one query (e.g. protocol-wide charts), usually with a date range.
   */
  projectId?: string;
  /** Start UTC date in YYYY-MM-DD format (inclusive) */
  dateFrom?: string;
  /** End date in YYYY-MM-DD format (inclusive) */
  dateTo?: string;
  /**
   * Max rows. Default: 365. `getDailySnapshots` sends it as is (max 1000, no `hasMore`: a longer
   * window is cut); `iterateDailySnapshots` requests `first + 1` (1 to 999).
   */
  first?: number;
  skip?: number;
  orderDirection?: "asc" | "desc";
}

export interface AttesterFilters {
  /** Max rows. Default: 100, max 1000 (sent as is, no `hasMore`). */
  first?: number;
  skip?: number;
  /** Filter by active status */
  active?: boolean;
}

export interface PageResult<T> {
  items: T[];
  hasMore: boolean;
}
