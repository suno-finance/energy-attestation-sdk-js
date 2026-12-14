import { ConfigurationError } from "./errors.js";
import { getNetworkConfig } from "./networks.js";
import {
  aggregateReadingsByDay,
  evaluateProjectIntegrity,
  type AggregateReadingsResult,
  type OnChainTotalsReader,
  type ProjectIntegrityReport,
} from "./analytics.js";
import type {
  EnergyQueryConfig,
  SubgraphProtocol,
  SubgraphEnergyType,
  SubgraphWatcher,
  SubgraphWatcherDetail,
  SubgraphProject,
  SubgraphEnergyAttestation,
  SubgraphDailySnapshot,
  SubgraphProjectAttester,
  SubgraphWatcherAttester,
  SubgraphWatcherOwnershipTransfer,
  WatcherFilters,
  ProjectFilters,
  AttestationFilters,
  DailySnapshotFilters,
  AttesterFilters,
  PageResult,
} from "./query-types.js";

/** Printable ASCII without whitespace: safe as an HTTP header value. */
const API_KEY_PATTERN = /^[\x21-\x7e]+$/;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Rejects subgraph URLs that would leak credentials. Relative URLs (a browser
 * app behind its own proxy, e.g. `/api/subgraph/<id>`) are allowed as they are.
 */
function validateSubgraphUrl(url: string, apiKey: string | undefined): void {
  if (url.startsWith("/")) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ConfigurationError("subgraphUrl is not a valid absolute or root-relative URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConfigurationError("subgraphUrl must use http(s)");
  }
  if (parsed.username || parsed.password) {
    throw new ConfigurationError(
      "subgraphUrl must not embed credentials (user:password@) — pass the key as apiKey",
    );
  }
  if (apiKey && parsed.protocol === "http:" && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new ConfigurationError(
      "refusing to send the apiKey over plain http — use an https subgraphUrl",
    );
  }
}

export class EnergyQuery {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly apiKey: string | undefined;

  constructor(config: EnergyQueryConfig) {
    const networkConfig = getNetworkConfig(config.network);
    const url = config.subgraphUrl ?? networkConfig.subgraphUrl;

    if (!url) {
      throw new ConfigurationError(
        `No subgraph URL available for ${config.network}. ` +
          `Provide an explicit subgraphUrl in your config, or use a network with a deployed subgraph.`,
      );
    }

    validateSubgraphUrl(url, config.apiKey);
    if (
      config.apiKey !== undefined &&
      config.apiKey !== "" &&
      !API_KEY_PATTERN.test(config.apiKey)
    ) {
      // Never echo the key itself in the message.
      throw new ConfigurationError(
        "apiKey contains whitespace or non-printable characters — copy it again from The Graph Studio",
      );
    }

    this.url = url;
    this.apiKey = config.apiKey || undefined;
    this.headers = { "Content-Type": "application/json" };

    if (config.apiKey) {
      this.headers["Authorization"] = `Bearer ${config.apiKey}`;
    }
  }

  /** Removes the API key and the endpoint URL (which may embed the key in its path) from error text. */
  private redact(text: string): string {
    let out = text;
    if (this.apiKey) out = out.split(this.apiKey).join("[redacted]");
    out = out.split(this.url).join("[subgraph url]");
    return out;
  }

  // ---------------------------------------------------------------------------
  // Internal GraphQL client
  // ---------------------------------------------------------------------------

  private async query<T>(gql: string, variables?: Record<string, unknown>): Promise<T> {
    const queryName = gql.match(/query\s+(\w+)/)?.[1] ?? "unknown";
    let response: Response;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);

    try {
      response = await fetch(this.url, {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ query: gql, variables }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new Error(
        `Subgraph request failed (query: ${queryName}): ${this.redact(String(err))}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new Error(
        `Subgraph HTTP ${response.status} error for query ${queryName}: ${response.statusText}`,
      );
    }

    let json: { data?: T; errors?: { message: string }[] };
    try {
      json = (await response.json()) as typeof json;
    } catch {
      throw new Error(`Subgraph returned a non-JSON response for query ${queryName}`);
    }

    if (json.errors?.length) {
      throw new Error(
        `Subgraph query error (${queryName}): ${this.redact(json.errors.map((e) => e.message).join(", "))}`,
      );
    }

    if (!json.data) {
      throw new Error(`Subgraph returned empty data for query ${queryName}`);
    }

    return json.data;
  }

  // ---------------------------------------------------------------------------
  // Protocol
  // ---------------------------------------------------------------------------

  /** Returns global protocol stats (total watchers, projects, energy). */
  async getProtocol(): Promise<SubgraphProtocol | null> {
    const data = await this.query<{ protocol: SubgraphProtocol | null }>(`
      {
        protocol(id: "protocol") {
          totalWatchers
          totalProjects
          totalAttestations
          totalGeneratedWh
          totalConsumedWh
          energyTypeAdmin
        }
      }
    `);
    return data.protocol;
  }

  // ---------------------------------------------------------------------------
  // Energy types
  // ---------------------------------------------------------------------------

  /** Returns all registered energy types. */
  async getEnergyTypes(): Promise<SubgraphEnergyType[]> {
    const data = await this.query<{ energyTypes: SubgraphEnergyType[] }>(`
      {
        energyTypes(first: 50, orderBy: id, orderDirection: asc) {
          id
          name
          registered
          totalGeneratedWh
        }
      }
    `);
    return data.energyTypes;
  }

  // ---------------------------------------------------------------------------
  // Watchers
  // ---------------------------------------------------------------------------

  /**
   * Returns a single watcher by ID, including its projects, attesters,
   * and ownership history.
   */
  async getWatcher(id: string): Promise<SubgraphWatcherDetail | null> {
    const data = await this.query<{ watcher: SubgraphWatcherDetail | null }>(
      `query GetWatcher($id: ID!) {
        watcher(id: $id) {
          id
          name
          owner
          registered
          totalGeneratedWh
          totalConsumedWh
          projectCount
          createdAt
          createdAtBlock
          projects(first: 100, orderBy: createdAt, orderDirection: asc) {
            id
            name
            registered
            totalGeneratedWh
            totalConsumedWh
            lastToTimestamp
            metadataURI
            attestationCount
            energyType { id name }
          }
          watcherAttesters(first: 100) {
            id
            attester
            active
            addedAt
            addedAtBlock
          }
          ownershipHistory(orderBy: timestamp, orderDirection: asc) {
            id
            previousOwner
            newOwner
            timestamp
            blockNumber
            txHash
          }
        }
      }`,
      { id },
    );
    return data.watcher;
  }

  /** Returns a list of watchers with optional filtering and pagination. */
  async getWatchers(filters: WatcherFilters = {}): Promise<PageResult<SubgraphWatcher>> {
    const {
      first = 100,
      skip = 0,
      orderBy = "createdAt",
      orderDirection = "desc",
      registered,
      owner,
    } = filters;

    const where: Record<string, unknown> = {};
    if (registered !== undefined) where["registered"] = registered;
    if (owner) where["owner"] = owner.toLowerCase();

    const data = await this.query<{ watchers: SubgraphWatcher[] }>(
      `query GetWatchers($first: Int, $skip: Int, $orderBy: Watcher_orderBy, $orderDirection: OrderDirection, $where: Watcher_filter) {
        watchers(first: $first, skip: $skip, orderBy: $orderBy, orderDirection: $orderDirection, where: $where) {
          id
          name
          owner
          registered
          totalGeneratedWh
          totalConsumedWh
          projectCount
          createdAt
          createdAtBlock
        }
      }`,
      { first: first + 1, skip, orderBy, orderDirection, where },
    );
    const hasMore = data.watchers.length > first;
    return { items: hasMore ? data.watchers.slice(0, first) : data.watchers, hasMore };
  }

  /** Async generator that pages through all watchers matching the given filters. */
  async *iterateWatchers(
    filters: Omit<WatcherFilters, "skip"> = {},
  ): AsyncGenerator<SubgraphWatcher> {
    const first = filters.first ?? 100;
    let skip = 0;
    while (true) {
      const result = await this.getWatchers({ ...filters, first, skip });
      yield* result.items;
      if (!result.hasMore) break;
      skip += first;
    }
  }

  /** Returns the full ownership transfer history for a watcher. */
  async getWatcherOwnershipHistory(watcherId: string): Promise<SubgraphWatcherOwnershipTransfer[]> {
    const data = await this.query<{
      watcherOwnershipTransfers: SubgraphWatcherOwnershipTransfer[];
    }>(
      `query GetOwnershipHistory($watcherId: String!) {
        watcherOwnershipTransfers(
          where: { watcher: $watcherId }
          orderBy: timestamp
          orderDirection: asc
        ) {
          id
          previousOwner
          newOwner
          timestamp
          blockNumber
          txHash
          watcher { id name }
        }
      }`,
      { watcherId },
    );
    return data.watcherOwnershipTransfers;
  }

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  /** Returns a single project by ID. */
  async getProject(id: string): Promise<SubgraphProject | null> {
    const data = await this.query<{ project: SubgraphProject | null }>(
      `query GetProject($id: ID!) {
        project(id: $id) {
          id
          name
          registered
          totalGeneratedWh
          totalConsumedWh
          lastToTimestamp
          metadataURI
          attestationCount
          createdAt
          createdAtBlock
          watcher { id name }
          energyType { id name }
        }
      }`,
      { id },
    );
    return data.project;
  }

  /** Returns a list of projects with optional filtering and pagination. */
  async getProjects(filters: ProjectFilters = {}): Promise<PageResult<SubgraphProject>> {
    const {
      first = 100,
      skip = 0,
      orderBy = "createdAt",
      orderDirection = "desc",
      watcherId,
      energyTypeId,
      registered,
    } = filters;

    const where: Record<string, unknown> = {};
    if (watcherId !== undefined) where["watcher"] = watcherId;
    if (registered !== undefined) where["registered"] = registered;
    if (energyTypeId !== undefined) {
      // consumers have energyType = null in the subgraph
      where["energyType"] = energyTypeId === "0" ? null : energyTypeId;
    }

    const data = await this.query<{ projects: SubgraphProject[] }>(
      `query GetProjects($first: Int, $skip: Int, $orderBy: Project_orderBy, $orderDirection: OrderDirection, $where: Project_filter) {
        projects(first: $first, skip: $skip, orderBy: $orderBy, orderDirection: $orderDirection, where: $where) {
          id
          name
          registered
          totalGeneratedWh
          totalConsumedWh
          lastToTimestamp
          metadataURI
          attestationCount
          createdAt
          createdAtBlock
          watcher { id name }
          energyType { id name }
        }
      }`,
      { first: first + 1, skip, orderBy, orderDirection, where },
    );
    const hasMore = data.projects.length > first;
    return { items: hasMore ? data.projects.slice(0, first) : data.projects, hasMore };
  }

  /** Async generator that pages through all projects matching the given filters. */
  async *iterateProjects(
    filters: Omit<ProjectFilters, "skip"> = {},
  ): AsyncGenerator<SubgraphProject> {
    const first = filters.first ?? 100;
    let skip = 0;
    while (true) {
      const result = await this.getProjects({ ...filters, first, skip });
      yield* result.items;
      if (!result.hasMore) break;
      skip += first;
    }
  }

  // ---------------------------------------------------------------------------
  // Attestations
  // ---------------------------------------------------------------------------

  /** Returns a single energy attestation by its EAS UID. */
  async getAttestation(uid: string): Promise<SubgraphEnergyAttestation | null> {
    const data = await this.query<{
      energyAttestation: SubgraphEnergyAttestation | null;
    }>(
      `query GetAttestation($id: ID!) {
        energyAttestation(id: $id) {
          id
          fromTimestamp
          toTimestamp
          energyWh
          attester
          metadataURI
          readings
          replaced
          replacedBy { id }
          replaces { id }
          blockTimestamp
          blockNumber
          txHash
          project { id name }
          energyType { id name }
        }
      }`,
      { id: uid },
    );
    return data.energyAttestation;
  }

  /** Returns a list of energy attestations with optional filtering and pagination. */
  async getAttestations(
    filters: AttestationFilters = {},
  ): Promise<PageResult<SubgraphEnergyAttestation>> {
    const {
      first = 100,
      skip = 0,
      orderBy = "fromTimestamp",
      orderDirection = "asc",
      projectId,
      projectIds,
      attester,
      replaced,
      fromTimestamp_gte,
      fromTimestamp_lte,
      toTimestamp_gte,
      toTimestamp_lte,
      energyTypeId,
    } = filters;

    const where: Record<string, unknown> = {};
    if (projectId !== undefined) where["project"] = projectId;
    else if (projectIds !== undefined) where["project_in"] = projectIds;
    if (attester) where["attester"] = attester.toLowerCase();
    if (replaced !== undefined) where["replaced"] = replaced;
    if (fromTimestamp_gte) where["fromTimestamp_gte"] = fromTimestamp_gte;
    if (fromTimestamp_lte) where["fromTimestamp_lte"] = fromTimestamp_lte;
    if (toTimestamp_gte) where["toTimestamp_gte"] = toTimestamp_gte;
    if (toTimestamp_lte) where["toTimestamp_lte"] = toTimestamp_lte;
    if (energyTypeId !== undefined) {
      where["energyType"] = energyTypeId === "0" ? null : energyTypeId;
    }

    const data = await this.query<{
      energyAttestations: SubgraphEnergyAttestation[];
    }>(
      `query GetAttestations($first: Int, $skip: Int, $orderBy: EnergyAttestation_orderBy, $orderDirection: OrderDirection, $where: EnergyAttestation_filter) {
        energyAttestations(first: $first, skip: $skip, orderBy: $orderBy, orderDirection: $orderDirection, where: $where) {
          id
          fromTimestamp
          toTimestamp
          energyWh
          attester
          metadataURI
          readings
          replaced
          replacedBy { id }
          replaces { id }
          blockTimestamp
          blockNumber
          txHash
          project { id name }
          energyType { id name }
        }
      }`,
      { first: first + 1, skip, orderBy, orderDirection, where },
    );
    const hasMore = data.energyAttestations.length > first;
    return {
      items: hasMore ? data.energyAttestations.slice(0, first) : data.energyAttestations,
      hasMore,
    };
  }

  /** Async generator that pages through all attestations matching the given filters. */
  async *iterateAttestations(
    filters: Omit<AttestationFilters, "skip"> = {},
  ): AsyncGenerator<SubgraphEnergyAttestation> {
    const first = filters.first ?? 100;
    let skip = 0;
    while (true) {
      const result = await this.getAttestations({ ...filters, first, skip });
      yield* result.items;
      if (!result.hasMore) break;
      skip += first;
    }
  }

  /**
   * Returns only **active** attestations (`replaced: false`).
   *
   * A replacement supersedes the attestation it `replaces`; both stay indexed.
   * Summing a list that contains both counts the period twice, so any energy
   * total built from attestations should use this method (or filter with
   * `filterActiveAttestations`).
   */
  async getActiveAttestations(
    filters: Omit<AttestationFilters, "replaced"> = {},
  ): Promise<PageResult<SubgraphEnergyAttestation>> {
    return this.getAttestations({ ...filters, replaced: false });
  }

  /** Async generator over every active attestation matching the filters. */
  async *iterateActiveAttestations(
    filters: Omit<AttestationFilters, "skip" | "replaced"> = {},
  ): AsyncGenerator<SubgraphEnergyAttestation> {
    yield* this.iterateAttestations({ ...filters, replaced: false });
  }

  /**
   * Daily energy of a project in an arbitrary IANA time zone, computed from the
   * `readings` of its active attestations (see `aggregateReadingsByDay`).
   *
   * Unlike `getDailySnapshots`, whose days are UTC days, this returns local
   * calendar days, e.g. `timeZone: "America/Bogota"`.
   *
   * @param options.dateFrom - First local day to keep (`YYYY-MM-DD`, inclusive)
   * @param options.dateTo - Last local day to keep (`YYYY-MM-DD`, inclusive)
   */
  async getDailyEnergy(
    projectId: string,
    options: { timeZone?: string; dateFrom?: string; dateTo?: string } = {},
  ): Promise<AggregateReadingsResult> {
    const attestations: SubgraphEnergyAttestation[] = [];
    for await (const a of this.iterateActiveAttestations({ projectId })) attestations.push(a);

    const result = aggregateReadingsByDay(attestations, { timeZone: options.timeZone });
    const { dateFrom, dateTo } = options;
    if (!dateFrom && !dateTo) return result;

    const days = result.days.filter(
      (d) => (!dateFrom || d.date >= dateFrom) && (!dateTo || d.date <= dateTo),
    );
    let totalWh = 0n;
    for (const d of days) totalWh += d.wh;
    return { days, totalWh, unresolved: result.unresolved };
  }

  /**
   * Compares a project's subgraph data with the on-chain registry accumulators
   * and reports every mismatch (it never throws on a mismatch).
   *
   * Checks the subgraph project total, the sum of the active attestations'
   * `energyWh`, the sum of their `readings` and `lastToTimestamp` against the
   * registry, and flags attestations whose `readings` are empty or do not add
   * up to `energyWh`.
   *
   * @param chain - Anything exposing the registry getters; pass `sdk.read`.
   */
  async checkProjectIntegrity(
    chain: OnChainTotalsReader,
    projectId: string,
  ): Promise<ProjectIntegrityReport> {
    const project = await this.getProject(projectId);
    if (!project) {
      return {
        projectId,
        ok: false,
        kind: "generator",
        totals: {
          onChainWh: 0n,
          subgraphProjectWh: 0n,
          activeAttestationsWh: 0n,
          activeReadingsWh: 0n,
        },
        activeAttestationCount: 0,
        issues: [
          { code: "PROJECT_NOT_FOUND", message: `project ${projectId} is not in the subgraph` },
        ],
      };
    }

    const activeAttestations: SubgraphEnergyAttestation[] = [];
    for await (const a of this.iterateActiveAttestations({ projectId })) activeAttestations.push(a);

    const [totalGenerated, totalConsumed, lastTimestamp] = await Promise.all([
      chain.getTotalGeneratedEnergy(BigInt(projectId)),
      chain.getTotalConsumedEnergy(BigInt(projectId)),
      chain.getProjectLastTimestamp(BigInt(projectId)),
    ]);

    return evaluateProjectIntegrity({
      project,
      activeAttestations,
      onChain: { totalGenerated, totalConsumed, lastTimestamp },
    });
  }

  // ---------------------------------------------------------------------------
  // Daily snapshots
  // ---------------------------------------------------------------------------

  /**
   * Returns daily energy snapshots for a project.
   * Useful for building charts and analytics dashboards.
   */
  async getDailySnapshots(filters: DailySnapshotFilters): Promise<SubgraphDailySnapshot[]> {
    const { projectId, dateFrom, dateTo, first = 365, skip = 0, orderDirection = "asc" } = filters;

    const where: Record<string, unknown> = {};
    if (projectId !== undefined) where["project"] = projectId;
    if (dateFrom) where["date_gte"] = dateFrom;
    if (dateTo) where["date_lte"] = dateTo;

    const data = await this.query<{
      dailyEnergySnapshots: SubgraphDailySnapshot[];
    }>(
      `query GetDailySnapshots($first: Int, $skip: Int, $orderDirection: OrderDirection, $where: DailyEnergySnapshot_filter) {
        dailyEnergySnapshots(first: $first, skip: $skip, orderBy: date, orderDirection: $orderDirection, where: $where) {
          id
          date
          timestamp
          generatedWh
          consumedWh
          attestationCount
          project { id name }
        }
      }`,
      { first, skip, orderDirection, where },
    );
    return data.dailyEnergySnapshots;
  }

  /** Async generator that pages through all daily snapshots matching the given filters. */
  async *iterateDailySnapshots(
    filters: Omit<DailySnapshotFilters, "skip">,
  ): AsyncGenerator<SubgraphDailySnapshot> {
    const first = filters.first ?? 365;
    let skip = 0;
    while (true) {
      const items = await this.getDailySnapshots({ ...filters, first: first + 1, skip });
      const hasMore = items.length > first;
      yield* hasMore ? items.slice(0, first) : items;
      if (!hasMore) break;
      skip += first;
    }
  }

  // ---------------------------------------------------------------------------
  // Attesters
  // ---------------------------------------------------------------------------

  /** Returns the attesters authorized for a project, or for several projects when given an array of ids. */
  async getProjectAttesters(
    projectId: string | string[],
    filters: AttesterFilters = {},
  ): Promise<SubgraphProjectAttester[]> {
    const { first = 100, skip = 0, active } = filters;

    // An array queries several projects in one request (project_in).
    const where: Record<string, unknown> = Array.isArray(projectId)
      ? { project_in: projectId }
      : { project: projectId };
    if (active !== undefined) where["active"] = active;

    const data = await this.query<{
      projectAttesters: SubgraphProjectAttester[];
    }>(
      `query GetProjectAttesters($first: Int, $skip: Int, $where: ProjectAttester_filter) {
        projectAttesters(first: $first, skip: $skip, where: $where) {
          id
          attester
          active
          addedAt
          addedAtBlock
          project { id name }
        }
      }`,
      { first, skip, where },
    );
    return data.projectAttesters;
  }

  /** Returns the list of attesters authorized at the watcher level. */
  async getWatcherAttesters(
    watcherId: string,
    filters: AttesterFilters = {},
  ): Promise<SubgraphWatcherAttester[]> {
    const { first = 100, skip = 0, active } = filters;

    const where: Record<string, unknown> = { watcher: watcherId };
    if (active !== undefined) where["active"] = active;

    const data = await this.query<{
      watcherAttesters: SubgraphWatcherAttester[];
    }>(
      `query GetWatcherAttesters($first: Int, $skip: Int, $where: WatcherAttester_filter) {
        watcherAttesters(first: $first, skip: $skip, where: $where) {
          id
          attester
          active
          addedAt
          addedAtBlock
          watcher { id name }
        }
      }`,
      { first, skip, where },
    );
    return data.watcherAttesters;
  }
}
