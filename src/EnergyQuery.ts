import { ConfigurationError, SubgraphSuspensionFieldsMissingError } from "./errors.js";
import { getNetworkConfig } from "./networks.js";
import {
  aggregateReadingsByDay,
  validateAggregateOptions,
  evaluateProjectIntegrity,
  localDayStart,
  dayStartUtc,
  pinnedUnavailableMessage,
  type IntegrityIssue,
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
  SubgraphProjectPendingTransfer,
  SubgraphEnergyAttestation,
  SubgraphDailySnapshot,
  SubgraphProjectAttester,
  SubgraphWatcherAttester,
  SubgraphWatcherOwnershipTransfer,
  SubgraphWatcherSuspension,
  WatcherFilters,
  ProjectFilters,
  AttestationFilters,
  DailySnapshotFilters,
  AttesterFilters,
  PageResult,
} from "./query-types.js";

/** Printable ASCII without whitespace: safe as an HTTP header value. */
const API_KEY_PATTERN = /^[\x21-\x7e]+$/;

/** A safe, well-known error code (ECONNREFUSED, ETIMEDOUT, UND_ERR_*...) of a fetch failure, if any. */
function errorCode(err: unknown): string | undefined {
  const seen: unknown[] = [err, (err as { cause?: unknown } | null)?.cause];
  for (const e of seen) {
    const code = (e as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^(E[A-Z0-9_]+|UND_ERR_[A-Z_]+)$/.test(code)) return code;
  }
  if ((err as { name?: string } | null)?.name === "AbortError") return "ABORTED";
  return undefined;
}

/** Blocks to step back when a read pinned to the subgraph head is unavailable. */
const PIN_RETRY_BLOCKS = 10;

/**
 * Errors that mean "state/data at that block is not available", as opposed to a
 * real failure. Each pattern maps to a FIXED label: matched text is never
 * returned, because it can carry an RPC URL or key.
 */
const PIN_UNAVAILABLE_PATTERNS: [RegExp, string][] = [
  [/\bmissing trie node\b/i, "missing trie node"],
  [/\bheader not found\b/i, "header not found"],
  [/\bunknown block\b(?!\s+[a-z])/i, "block not found"],
  [
    /\bblock (?:#\d+|0x[0-9a-f]+|\d+|number \d+|with (?:number|hash) \S+) (?:was |is )?not found\b/i,
    "block not found",
  ],
  [/\bdoes not have access to archive state\b/i, "archive state unavailable"],
  [/\bno state available for block\b/i, "pruned state"],
  [
    /\bhistorical state\b[^|]{0,60}\b(?:is not available|not available|unavailable|pruned)\b/i,
    "pruned state",
  ],
  [/\bstate at block \S+ (?:is |has been )?(?:pruned|not available)\b/i, "pruned state"],
  [/\bblock (?:#\d+|0x[0-9a-f]+|\d+) (?:has been |is )?pruned\b/i, "pruned state"],
  [/\bhas only indexed up to block\b/i, "indexer behind"],
  [/\bdata for block number \d+ is therefore not yet available\b/i, "indexer behind"],
  [/\bindexer (?:is |fell |is running )?behind\b(?!\s+on\b)/i, "indexer behind"],
];

/** Returns a fixed label when `err` means a pinned block is unavailable, else undefined. */
function pinUnavailableReason(err: unknown): string | undefined {
  const texts: string[] = [];
  let e: unknown = err;
  for (let i = 0; i < 3 && e; i++) {
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string") texts.push(msg);
    const info = (e as { info?: { error?: { message?: unknown } } }).info?.error?.message;
    if (typeof info === "string") texts.push(info);
    e = (e as { cause?: unknown }).cause;
  }
  const hay = texts.join(" | ");
  for (const [re, label] of PIN_UNAVAILABLE_PATTERNS) {
    if (re.test(hay)) return label;
  }
  return undefined;
}

type IntegritySnapshot =
  | { project: null }
  | {
      project: SubgraphProject;
      activeAttestations: SubgraphEnergyAttestation[];
      onChain: { totalGenerated: bigint; totalConsumed: bigint; lastTimestamp: bigint };
      watcherSuspended: boolean | undefined;
    };

const DAY_MARGIN_SECONDS = 86_400n;

const SUSPENSION_FIELDS =
  "(?:suspended|suspendedReason|suspendedAt|pendingOwner|suspensions|pendingTransferTo|pendingTransferProposer)";
/**
 * The exact GraphQL error texts recognised as "this subgraph has no registry v2 suspension field".
 * Each pattern is anchored to the phrase and to the quoted field name, with no free gap, so
 * unrelated errors (or another error joined by ", ") never match:
 * - graph-node: Type `Watcher` has no field `suspended`
 * - graphql-js style: Cannot query field "suspended" on type "Watcher"
 * - `where` filter (best effort, wording not verified against graph-node source):
 *   Field "suspended" is not defined by type "Watcher_filter" / Unknown field `suspended` on Watcher_filter
 */
const MISSING_SUSPENSION_FIELD: RegExp[] = [
  new RegExp(`\\bhas no field\\s+[\`"']${SUSPENSION_FIELDS}[\`"']`, "i"),
  new RegExp(`\\bcannot query field\\s+[\`"']${SUSPENSION_FIELDS}[\`"']`, "i"),
  new RegExp(
    `\\bfield\\s+[\`"']${SUSPENSION_FIELDS}[\`"']\\s+is not defined by type\\s+[\`"']?Watcher_filter\\b`,
    "i",
  ),
  new RegExp(`\\bunknown field\\s+[\`"']${SUSPENSION_FIELDS}[\`"'][^,|]*Watcher_filter\\b`, "i"),
];

/**
 * `true` when `err` is the GraphQL error a subgraph deployment WITHOUT registry v2 support
 * returns for the suspension fields (`Type \`Watcher\` has no field \`suspended\``, also for
 * `suspendedReason`, `suspendedAt`, `pendingOwner`, `suspensions`, `Project`-side watcher
 * selections, and the project-transfer fields `Project.pendingTransferTo` /
 * `pendingTransferProposer`). Lets callers tell "old subgraph" from a transient error.
 */
export function isSubgraphMissingSuspensionFields(err: unknown): boolean {
  if (
    err instanceof SubgraphSuspensionFieldsMissingError ||
    // survives ESM/CJS dual loads and serialisation, where instanceof fails
    (err as { name?: unknown } | null)?.name === "SubgraphSuspensionFieldsMissingError"
  ) {
    return true;
  }
  const msg = (err as { message?: unknown } | null)?.message;
  return typeof msg === "string" && MISSING_SUSPENSION_FIELD.some((re) => re.test(msg));
}

const OLD_SUBGRAPH_MESSAGE =
  "this subgraph deployment predates registry v2 suspension fields (Watcher.suspended); use a deployment with registry v2 support";

const OLD_SUBGRAPH_TRANSFER_MESSAGE =
  "this subgraph deployment predates the registry v2 project-transfer fields (Project.pendingTransferTo); use a deployment built for the two-step project transfer";

/** Runs `fn`, mapping the old-subgraph GraphQL error to one clear message (same rule everywhere). */
async function withSuspensionFieldMapping<T>(
  fn: () => Promise<T>,
  message = OLD_SUBGRAPH_MESSAGE,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isSubgraphMissingSuspensionFields(err)) {
      throw new SubgraphSuspensionFieldsMissingError(message, { cause: err });
    }
    throw err;
  }
}

/** The Graph rejects a request for more than this many rows. */
const MAX_ROWS_PER_REQUEST = 1000;

/**
 * Paged methods ask the subgraph for `first + 1` rows (to compute `hasMore`), so the largest
 * `first` they accept is 999; methods that ask for exactly `first` accept up to 1000.
 * @throws {ConfigurationError} If `first` is not an integer in min..max. Single-page getters accept 0
 * (an empty page); `iterate*` helpers require at least 1 (a page size of 0 would never advance).
 */
function assertPageSize(first: number, method: string, extraRow = true, min = 0): void {
  const max = extraRow ? MAX_ROWS_PER_REQUEST - 1 : MAX_ROWS_PER_REQUEST;
  if (!Number.isInteger(first) || first < min || first > max) {
    throw new ConfigurationError(
      `${method}: first must be an integer between ${min} and ${max} (The Graph serves at most ${MAX_ROWS_PER_REQUEST} rows per request${extraRow ? ", and the SDK asks for one extra row to compute hasMore" : ""}), got ${String(first)}`,
    );
  }
}

/**
 * `true` only when `err` is a genuine EVM revert with no revert data: what a v1 registry proxy
 * returns for a function it does not have (`isWatcherSuspended`).
 *
 * ethers v6 turns ANY JSON-RPC error on `eth_call` (rate limit, timeout, internal error, missing
 * trie node...) into a CALL_EXCEPTION, and then writes `shortMessage`/`message` ("missing revert
 * data") and `reason` itself, so those fields prove nothing and are never read. The rule:
 *
 * 1. a pruned-state error recognised by `pinUnavailableReason` is not v1. Limit: when `data` is
 *    truthy ethers rethrows a fresh error without `info`, so a node answering a pruned-state
 *    message together with `data: "0x"` would be classed as v1; no major client is known to do so;
 * 2. `data === "0x"` is v1: ethers only extracts data when the node's own message matched
 *    /revert/i (anvil, hardhat);
 * 3. `data == null` is v1 only if the node's own text (`info.error.message`) contains "revert"
 *    (geth: "execution reverted");
 * 4. any other data, or any other error, is NOT v1 and is rethrown by the caller.
 *
 * Known trade-off: Nethermind's "VM execution error." (data "revert") is treated as unknown,
 * the safe direction (a real suspension is never hidden).
 */
export function isMissingFunctionRevert(err: unknown): boolean {
  const e = err as {
    code?: string;
    data?: string | null;
    info?: { error?: { message?: unknown } };
  } | null;
  if (!e || e.code !== "CALL_EXCEPTION") return false;
  if (pinUnavailableReason(err)) return false;
  if (e.data === "0x") return true;
  if (e.data !== undefined && e.data !== null) return false;
  const nodeText = e.info?.error?.message;
  return typeof nodeText === "string" && /revert/i.test(nodeText);
}

/**
 * What the WHATWG URL parser does first: strip leading/trailing C0 controls and
 * spaces and remove every ASCII tab, CR and LF, so " //evil.com" or "/\t/evil.com"
 * cannot hide a scheme-relative URL from the checks.
 */
function normalizeLikeWhatwg(input: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input.charCodeAt(start) <= 0x20) start++;
  while (end > start && input.charCodeAt(end - 1) <= 0x20) end--;
  return input.slice(start, end).replace(/[\t\r\n]/g, "");
}

/** Loopback, RFC1918, single-label (docker service) and host.docker.internal hosts. */
function isLocalOrPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "host.docker.internal" || host === "::1" || host === "0.0.0.0") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  // single-label name such as a docker-compose service ("subgraph")
  return !host.includes(".") && !host.includes(":");
}

/**
 * Rejects subgraph URLs that would leak credentials: embedded `user:pass@`,
 * non-http(s) schemes, and an `apiKey` sent over plain http to a public host.
 * Root-relative proxy paths (`/api/subgraph/<id>`) and any other string that is
 * not an absolute URL are accepted as before (1.2.0 accepted any string).
 * A protocol-relative `//host/path` gets the same checks as an https URL.
 */
function validateSubgraphUrl(url: string, apiKey: string | undefined): void {
  // `//host`, `/\host`, `\\host`... are scheme-relative: the page decides http or https, so
  // check them as plain http (the worst case) for the apiKey rule.
  const normalized = normalizeLikeWhatwg(url);
  const schemeRelative = /^[/\\]{2}/.test(normalized);
  let parsed: URL;
  try {
    parsed = new URL(schemeRelative ? `http:${normalized.replace(/\\/g, "/")}` : normalized);
  } catch {
    return; // not absolute (e.g. "/api/x" or "api/x"): resolved by fetch against the page origin
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConfigurationError("subgraphUrl must use http(s)");
  }
  if (parsed.username || parsed.password) {
    throw new ConfigurationError(
      "subgraphUrl must not embed credentials (user:password@) — pass the key as apiKey",
    );
  }
  if (apiKey && parsed.protocol === "http:" && !isLocalOrPrivateHost(parsed.hostname)) {
    throw new ConfigurationError(
      schemeRelative
        ? "scheme-relative subgraphUrl may resolve to plain http: use an explicit https:// URL when sending an apiKey to a public host"
        : "refusing to send the apiKey over plain http to a public host — use an https subgraphUrl",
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

  /**
   * Best-effort removal of the API key and endpoint URL (which may embed the
   * key in its path) from error text: raw, percent-encoded, normalized-URL and
   * case-insensitive forms.
   */
  private redact(text: string): string {
    const needles = new Set<string>();
    const add = (v: string | undefined) => {
      if (v && v.length >= 3) needles.add(v);
    };
    if (this.apiKey) {
      add(this.apiKey);
      add(encodeURIComponent(this.apiKey));
      add(encodeURI(this.apiKey));
    }
    add(this.url);
    try {
      const u = new URL(this.url);
      add(u.href);
      add(`${u.origin}${u.pathname}`);
      if (u.pathname.length > 1) add(u.pathname);
      add(u.host);
    } catch {
      // relative URL: nothing more to normalize
    }
    let out = text;
    // longest first so a full URL is replaced before its parts
    for (const n of [...needles].sort((x, y) => y.length - x.length)) {
      out = out.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[redacted]");
    }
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
      // The raw error is deliberately not attached as `cause`: it can embed the URL or API key.
      const code = errorCode(err);
      const error = new Error(
        `Subgraph request failed (query: ${queryName})${code ? ` [${code}]` : ""}: ${this.redact(String(err))}`,
      );
      if (code) (error as Error & { code?: string }).code = code;
      throw error;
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

  /**
   * Returns every energy type entity the subgraph knows (ids 1-255; id 0 is the consumer sentinel
   * and never an entity, `first: 256` is a harmless margin that can never truncate), sorted by
   * numeric id. Despite the name it also returns types that were
   * removed: check `registered` (removed types stay with `registered: false` and keep their totals).
   */
  async getEnergyTypes(): Promise<SubgraphEnergyType[]> {
    const data = await this.query<{ energyTypes: SubgraphEnergyType[] }>(`
      {
        energyTypes(first: 256, orderBy: id, orderDirection: asc) {
          id
          name
          registered
          totalGeneratedWh
        }
      }
    `);
    // The subgraph orders `id` as a string ("1", "10", "11", ..., "2"): sort numerically instead.
    return [...data.energyTypes].sort((a, b) => Number(a.id) - Number(b.id) || 0);
  }

  // ---------------------------------------------------------------------------
  // Watchers
  // ---------------------------------------------------------------------------

  /**
   * Returns a single watcher by ID, including its projects, attesters,
   * and ownership history.
   */
  async getWatcher(
    id: string,
    options: { includeSuspension?: boolean } = {},
  ): Promise<SubgraphWatcherDetail | null> {
    const suspension = options.includeSuspension
      ? "\n          suspended suspendedReason suspendedAt"
      : "";
    const run = () =>
      this.query<{ watcher: SubgraphWatcherDetail | null }>(
        `query GetWatcher($id: ID!) {
        watcher(id: $id) {
          id${suspension}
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
    const data = options.includeSuspension ? await withSuspensionFieldMapping(run) : await run();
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
      suspended,
    } = filters;
    assertPageSize(first, "getWatchers");
    const includeSuspension = filters.includeSuspension === true || suspended !== undefined;

    const where: Record<string, unknown> = {};
    if (registered !== undefined) where["registered"] = registered;
    if (owner) where["owner"] = owner.toLowerCase();
    if (suspended !== undefined) where["suspended"] = suspended;

    const run = () =>
      this.query<{ watchers: SubgraphWatcher[] }>(
        `query GetWatchers($first: Int, $skip: Int, $orderBy: Watcher_orderBy, $orderDirection: OrderDirection, $where: Watcher_filter) {
        watchers(first: $first, skip: $skip, orderBy: $orderBy, orderDirection: $orderDirection, where: $where) {
          id${includeSuspension ? "\n          suspended suspendedReason suspendedAt" : ""}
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
    const data = includeSuspension ? await withSuspensionFieldMapping(run) : await run();
    const hasMore = data.watchers.length > first;
    return { items: hasMore ? data.watchers.slice(0, first) : data.watchers, hasMore };
  }

  /** Async generator that pages through all watchers matching the given filters. */
  async *iterateWatchers(
    filters: Omit<WatcherFilters, "skip"> = {},
  ): AsyncGenerator<SubgraphWatcher> {
    const first = filters.first ?? 100;
    assertPageSize(first, "iterateWatchers", true, 1);
    let skip = 0;
    while (true) {
      const result = await this.getWatchers({ ...filters, first, skip });
      yield* result.items;
      if (!result.hasMore) break;
      skip += first;
    }
  }

  /**
   * Returns a watcher's suspension state, every suspension episode and its pending owner
   * proposal, or `null` if the watcher is not indexed.
   *
   * Requires a subgraph deployment with registry v2 support (fields `Watcher.suspended`,
   * `suspendedReason`, `suspendedAt`, `pendingOwner`, `suspensions`). Older deployments reject
   * the query with a GraphQL "has no field" error, which is mapped to a clear `Error`
   * ("this subgraph deployment predates registry v2 suspension fields"; classify it with
   * `isSubgraphMissingSuspensionFields`). At most 100 episodes are returned, oldest first;
   * `suspensionsTruncated` tells whether there are more.
   * For the live on-chain flag use `sdk.read.isWatcherSuspended`.
   *
   * Protocol-wide totals in the subgraph (`getProtocol`, `getEnergyTypes`) exclude suspended
   * watchers; every per-watcher, per-project and per-attestation figure keeps its value.
   */
  async getWatcherSuspension(watcherId: string): Promise<SubgraphWatcherSuspension | null> {
    const data = await withSuspensionFieldMapping(() =>
      this.query<{ watcher: Omit<SubgraphWatcherSuspension, "suspensionsTruncated"> | null }>(
        `query GetWatcherSuspension($id: ID!) {
        watcher(id: $id) {
          id
          suspended
          suspendedReason
          suspendedAt
          pendingOwner
          suspensions(orderBy: suspendedAt, orderDirection: asc, first: 101) {
            id
            reason
            suspendedAt
            suspendedAtBlock
            suspendedTxHash
            unsuspendedAt
            unsuspendedAtBlock
            unsuspendedTxHash
          }
        }
      }`,
        { id: watcherId },
      ),
    );
    const w = data.watcher;
    if (!w) return null;
    const truncated = w.suspensions.length > 100;
    return {
      ...w,
      suspensions: truncated ? w.suspensions.slice(0, 100) : w.suspensions,
      suspensionsTruncated: truncated,
    };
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
  async getProject(
    id: string,
    options: { includeWatcherSuspension?: boolean } = {},
  ): Promise<SubgraphProject | null> {
    return this.fetchProject(id, undefined, options.includeWatcherSuspension === true);
  }

  private async fetchProject(
    id: string,
    block?: number,
    withSuspension = false,
  ): Promise<SubgraphProject | null> {
    const run = () =>
      this.query<{ project: SubgraphProject | null }>(
        `query GetProject($id: ID!, $block: Block_height) {
        project(id: $id, block: $block) {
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
          watcher { id name${withSuspension ? " suspended" : ""} }
          energyType { id name }
        }
      }`,
        { id, block: block === undefined ? undefined : { number: block } },
      );
    const data = withSuspension ? await withSuspensionFieldMapping(run) : await run();
    return data.project;
  }

  /**
   * Returns the pending project transfer of a project as indexed by the subgraph (registry v2),
   * or `null` if the project is not indexed. `pendingTransferTo` / `pendingTransferProposer`
   * are `null` when no proposal is pending. `stale` is `true` when a proposal is pending but its
   * proposer is no longer the owner of the project's current watcher (the chain then rejects the
   * accept with `StaleProjectTransfer`). `stale` ignores registration: on a deregistered project
   * the accept reverts with `ProjectNotRegistered` even when `stale` is `false`. For the live on-chain state use
   * `sdk.read.getPendingProjectTransfer`.
   *
   * Requires a subgraph deployment built for the two-step project transfer; older deployments
   * fail with `SubgraphSuspensionFieldsMissingError` ("predates the registry v2 project-transfer
   * fields"; `isSubgraphMissingSuspensionFields` recognises it).
   */
  async getPendingProjectTransfer(
    projectId: string,
  ): Promise<SubgraphProjectPendingTransfer | null> {
    const data = await withSuspensionFieldMapping(
      () =>
        this.query<{
          project: Omit<SubgraphProjectPendingTransfer, "stale"> | null;
        }>(
          `query GetPendingProjectTransfer($id: ID!) {
        project(id: $id) {
          id
          watcher { id name owner }
          pendingTransferTo { id name }
          pendingTransferProposer
        }
      }`,
          { id: projectId },
        ),
      OLD_SUBGRAPH_TRANSFER_MESSAGE,
    );
    const p = data.project;
    if (!p) return null;
    const stale =
      p.pendingTransferTo !== null &&
      (p.pendingTransferProposer ?? "").toLowerCase() !== p.watcher.owner.toLowerCase();
    return { ...p, stale };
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
      includeWatcherSuspension,
    } = filters;
    assertPageSize(first, "getProjects");

    const where: Record<string, unknown> = {};
    if (watcherId !== undefined) where["watcher"] = watcherId;
    if (registered !== undefined) where["registered"] = registered;
    if (energyTypeId !== undefined) {
      // consumers have energyType = null in the subgraph
      where["energyType"] = energyTypeId === "0" ? null : energyTypeId;
    }

    const run = () =>
      this.query<{ projects: SubgraphProject[] }>(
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
          watcher { id name${includeWatcherSuspension ? " suspended" : ""} }
          energyType { id name }
        }
      }`,
        { first: first + 1, skip, orderBy, orderDirection, where },
      );
    const data = includeWatcherSuspension ? await withSuspensionFieldMapping(run) : await run();
    const hasMore = data.projects.length > first;
    return { items: hasMore ? data.projects.slice(0, first) : data.projects, hasMore };
  }

  /** Async generator that pages through all projects matching the given filters. */
  async *iterateProjects(
    filters: Omit<ProjectFilters, "skip"> = {},
  ): AsyncGenerator<SubgraphProject> {
    const first = filters.first ?? 100;
    assertPageSize(first, "iterateProjects", true, 1);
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
    return this.fetchAttestations(filters, this.buildAttestationWhere(filters));
  }

  private buildAttestationWhere(filters: AttestationFilters): Record<string, unknown> {
    const {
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
    return where;
  }

  private async fetchAttestations(
    paging: Pick<AttestationFilters, "first" | "skip" | "orderDirection"> & {
      orderBy?: AttestationFilters["orderBy"] | "id";
    },
    where: Record<string, unknown>,
    block?: number,
  ): Promise<PageResult<SubgraphEnergyAttestation>> {
    const { first = 100, skip = 0, orderBy = "fromTimestamp", orderDirection = "asc" } = paging;
    assertPageSize(first, "getAttestations");

    const data = await this.query<{
      energyAttestations: SubgraphEnergyAttestation[];
    }>(
      `query GetAttestations($first: Int, $skip: Int, $orderBy: EnergyAttestation_orderBy, $orderDirection: OrderDirection, $where: EnergyAttestation_filter, $block: Block_height) {
        energyAttestations(first: $first, skip: $skip, orderBy: $orderBy, orderDirection: $orderDirection, where: $where, block: $block) {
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
      {
        first: first + 1,
        skip,
        orderBy,
        orderDirection,
        where,
        block: block === undefined ? undefined : { number: block },
      },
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
    assertPageSize(first, "iterateAttestations", true, 1);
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
   * Suspension: a watcher suspension (registry v2) never alters or hides history, and this
   * method does not filter by it: a suspended watcher's projects return their attestations
   * as usual. To know whether the project's watcher is suspended call
   * `sdk.read.isWatcherSuspended(watcherId)`; `checkProjectIntegrity` reports it.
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

  /**
   * Async generator over every active attestation matching the filters.
   *
   * Pages with keyset cursors, not `skip`, so a replacement landing mid-scan
   * cannot make it skip live rows, and The Graph's 5000 `skip` cap does not
   * apply. The cursor is `fromTimestamp_gt`, which is unique per project among
   * active attestations (a replacement keeps the period of the one it replaces).
   *
   * Ordering: attestations come grouped by project and chronological
   * (`fromTimestamp` ascending) inside each project. With `projectId` that is
   * the whole result. Without it, the projects are walked in `projectIds` order
   * if given, otherwise in project `id` order (string order, with a stable
   * `id_gt` cursor), so the result is NOT globally chronological; sort it
   * yourself if you need that.
   *
   * A custom `orderBy` or `orderDirection` falls back to plain `skip` paging,
   * which is NOT safe against replacements landing mid-scan and is capped at
   * 5000 skipped rows by The Graph.
   */
  async *iterateActiveAttestations(
    filters: Omit<AttestationFilters, "skip" | "replaced"> = {},
  ): AsyncGenerator<SubgraphEnergyAttestation> {
    yield* this.iterateActiveKeyset(filters);
  }

  private async *iterateActiveKeyset(
    filters: Omit<AttestationFilters, "skip" | "replaced">,
    block?: number,
  ): AsyncGenerator<SubgraphEnergyAttestation> {
    const first = filters.first ?? 100;
    assertPageSize(first, "iterateActiveAttestations", true, 1);
    const defaultOrder =
      (filters.orderBy === undefined || filters.orderBy === "fromTimestamp") &&
      (filters.orderDirection === undefined || filters.orderDirection === "asc");

    if (!defaultOrder) {
      const where = this.buildAttestationWhere({ ...filters, replaced: false });
      let skip = 0;
      while (true) {
        const r = await this.fetchAttestations({ ...filters, first, skip }, where, block);
        yield* r.items;
        if (!r.hasMore) return;
        skip += first;
      }
    }

    if (filters.projectId !== undefined) {
      yield* this.iterateProjectKeyset(filters, filters.projectId, first, block);
      return;
    }
    if (filters.projectIds !== undefined) {
      for (const id of filters.projectIds) {
        yield* this.iterateProjectKeyset(filters, id, first, block);
      }
      return;
    }
    for await (const id of this.iterateProjectIds(first, block)) {
      yield* this.iterateProjectKeyset(filters, id, first, block);
    }
  }

  /** Active attestations of one project, `fromTimestamp_gt` keyset, ascending. */
  private async *iterateProjectKeyset(
    filters: Omit<AttestationFilters, "skip" | "replaced">,
    projectId: string,
    first: number,
    block?: number,
  ): AsyncGenerator<SubgraphEnergyAttestation> {
    const baseWhere = this.buildAttestationWhere({
      ...filters,
      projectId,
      projectIds: undefined,
      replaced: false,
    });
    let cursor: string | undefined;
    while (true) {
      const where = cursor === undefined ? baseWhere : { ...baseWhere, fromTimestamp_gt: cursor };
      const r = await this.fetchAttestations(
        { first, skip: 0, orderBy: "fromTimestamp", orderDirection: "asc" },
        where,
        block,
      );
      yield* r.items;
      const last = r.items[r.items.length - 1];
      if (!r.hasMore || !last) return;
      cursor = last.fromTimestamp;
    }
  }

  /** Every project id, `id_gt` keyset (ids never change, so appends cannot shift the scan). */
  private async *iterateProjectIds(first: number, block?: number): AsyncGenerator<string> {
    assertPageSize(first, "iterateActiveAttestations");
    let cursor: string | undefined;
    while (true) {
      const data = await this.query<{ projects: { id: string }[] }>(
        `query GetProjectIds($first: Int, $where: Project_filter, $block: Block_height) {
          projects(first: $first, orderBy: id, orderDirection: asc, where: $where, block: $block) {
            id
          }
        }`,
        {
          first: first + 1,
          where: cursor === undefined ? {} : { id_gt: cursor },
          block: block === undefined ? undefined : { number: block },
        },
      );
      const hasMore = data.projects.length > first;
      const items = hasMore ? data.projects.slice(0, first) : data.projects;
      for (const p of items) yield p.id;
      const last = items[items.length - 1];
      if (!hasMore || !last) return;
      cursor = last.id;
    }
  }

  /**
   * Daily energy of a project in an arbitrary IANA time zone, computed from the
   * `readings` of its active attestations (see `aggregateReadingsByDay`).
   *
   * Unlike `getDailySnapshots`, whose days are UTC days, this returns local
   * calendar days, e.g. `timeZone: "America/Bogota"`.
   *
   * Per-project figures only: a suspended watcher (registry v2) keeps its history, and the
   * result is NOT filtered by suspension. Protocol-wide figures are not computed here; the
   * contract has no global accumulator and indexers are expected to exclude suspended
   * watchers from theirs.
   *
   * With `dateFrom`/`dateTo` only the attestations overlapping that window
   * (plus a one day margin for time zone edges) are downloaded, `days` is cut
   * to the local dates and `unresolved` lists only attestations whose period
   * overlaps the exact local window.
   *
   * @param options.dateFrom - First local day to keep (`YYYY-MM-DD`, inclusive)
   * @param options.dateTo - Last local day to keep (`YYYY-MM-DD`, inclusive)
   * @throws {ConfigurationError} On a malformed or impossible date, an unknown time zone or an
   *   unknown `dayAssignment` (all checked before anything is downloaded).
   */
  async getDailyEnergy(
    projectId: string,
    options: {
      timeZone?: string;
      dateFrom?: string;
      dateTo?: string;
      dayAssignment?: "start" | "midpoint";
    } = {},
  ): Promise<AggregateReadingsResult> {
    validateAggregateOptions(options); // before any download
    const { dateFrom, dateTo } = options;
    const timeZone = options.timeZone ?? "UTC";
    const filters: Omit<AttestationFilters, "skip" | "replaced"> = { projectId };
    let exactStart: bigint | undefined;
    let exactEnd: bigint | undefined; // exclusive
    if (dateFrom) {
      filters.toTimestamp_gte = (dayStartUtc(dateFrom) - DAY_MARGIN_SECONDS).toString();
      exactStart = localDayStart(dateFrom, timeZone);
    }
    if (dateTo) {
      filters.fromTimestamp_lte = (dayStartUtc(dateTo) + 2n * DAY_MARGIN_SECONDS).toString();
      const next = new Date(Number(dayStartUtc(dateTo)) * 1000 + 86_400_000)
        .toISOString()
        .slice(0, 10);
      exactEnd = localDayStart(next, timeZone);
    }

    const attestations: SubgraphEnergyAttestation[] = [];
    for await (const a of this.iterateActiveAttestations(filters)) attestations.push(a);

    const result = aggregateReadingsByDay(attestations, {
      timeZone,
      dayAssignment: options.dayAssignment,
    });
    if (!dateFrom && !dateTo) return result;

    const days = result.days.filter(
      (d) => (!dateFrom || d.date >= dateFrom) && (!dateTo || d.date <= dateTo),
    );
    let totalWh = 0n;
    for (const d of days) totalWh += d.wh;
    const byId = new Map(attestations.map((a) => [a.id, a]));
    const unresolved = result.unresolved.filter((u) => {
      // `unresolved` is derived from `attestations`, so every id is in `byId`.
      const a = byId.get(u.id) as SubgraphEnergyAttestation;
      return (
        (exactStart === undefined || BigInt(a.toTimestamp) > exactStart) &&
        (exactEnd === undefined || BigInt(a.fromTimestamp) < exactEnd)
      );
    });
    return { days, totalWh, unresolved };
  }

  /**
   * Compares a project's subgraph data with the on-chain registry accumulators
   * and reports every mismatch (it never throws on a mismatch).
   *
   * To avoid racing the indexer, it reads the subgraph's current block `N`
   * (`_meta`), queries the subgraph pinned to `N` and reads the registry at the
   * same block `N`. A subgraph that is behind the chain head is therefore fine.
   * The report carries `subgraphBlock` and `hasIndexingErrors`.
   *
   * Pinned reads can fail in a recognised way, and only then it retries once
   * at `N - 10` and, if that fails too, reads un-pinned. Recognised errors:
   * RPC `missing trie node`, `header not found`, `unknown block`, `block N not
   * found`, `does not have access to archive state`, `no state available for
   * block`, `historical state ... not available/unavailable/pruned`, `state at
   * block X (is|has been) pruned|not available`, `block N (is|has been) pruned`;
   * subgraph `has only indexed up to block`, `data for block number N is
   * therefore not yet available`, `indexer (is|fell|is running) behind` (not
   * followed by `on ...`). Any other error
   * (timeouts, 429, GraphQL errors, un-pinned failures) is rethrown. The
   * `PINNED_READ_UNAVAILABLE` message carries a fixed label for the reason,
   * never the error text (it may embed an RPC URL or key).
   *
   * An un-pinned report has `inconclusive: true` and an informational
   * `PINNED_READ_UNAVAILABLE` issue (its message carries a fixed label for the reason). Alert rule:
   * use `integrityAlerts(report)`: it always includes `PROJECT_NOT_FOUND`,
   * `SUBGRAPH_INDEXING_ERRORS` and per-attestation readings issues, includes the
   * subgraph-vs-chain value mismatches only when `!inconclusive`, and never
   * `PINNED_READ_UNAVAILABLE`. Also alert if `inconclusive` persists for N
   * consecutive runs.
   *
   * Checks the subgraph project total, the sum of the active attestations'
   * `energyWh`, the sum of their `readings` and `lastToTimestamp` against the
   * registry, and flags attestations whose `readings` are empty or do not add
   * up to `energyWh`. It always scans the project's full history (totals need it).
   *
   * Suspension (registry v2+): when `chain` exposes `isWatcherSuspended` (`sdk.read` does),
   * the project's watcher flag is read at the same block. A suspended watcher is reported as
   * `report.watcherSuspended === true` plus an informational `WATCHER_SUSPENDED` issue; it
   * does not make `ok` false (suspension never alters history, so the data must still match)
   * and `integrityAlerts` omits it. On a v1 registry (a genuine empty revert, see `isMissingFunctionRevert`) or a
   * reader without the method, `watcherSuspended` stays `undefined`.
   *
   * @param chain - Anything exposing the registry getters; pass `sdk.read`.
   */
  async checkProjectIntegrity(
    chain: OnChainTotalsReader,
    projectId: string,
  ): Promise<ProjectIntegrityReport> {
    const meta = await this.query<{
      _meta: { block: { number: number }; hasIndexingErrors: boolean } | null;
    }>(`query GetMeta { _meta { block { number } hasIndexingErrors } }`);
    if (!meta._meta) throw new Error("Subgraph did not return _meta");
    const head = meta._meta.block.number;
    const hasIndexingErrors = meta._meta.hasIndexingErrors;

    let block: number | undefined = head;
    let snapshot: IntegritySnapshot;
    let inconclusive = false;
    let reason: string | undefined;
    try {
      snapshot = await this.integritySnapshot(chain, projectId, head);
    } catch (err) {
      reason = pinUnavailableReason(err);
      if (!reason) throw err; // timeouts, 429, GraphQL errors...: not a pinning problem
      try {
        block = Math.max(1, head - PIN_RETRY_BLOCKS);
        snapshot = await this.integritySnapshot(chain, projectId, block);
      } catch (err2) {
        reason = pinUnavailableReason(err2);
        if (!reason) throw err2;
        block = undefined;
        inconclusive = true;
        snapshot = await this.integritySnapshot(chain, projectId, undefined);
      }
    }

    if (!snapshot.project) {
      const issues: IntegrityIssue[] = [
        { code: "PROJECT_NOT_FOUND", message: `project ${projectId} is not in the subgraph` },
      ];
      if (hasIndexingErrors) {
        issues.push({
          code: "SUBGRAPH_INDEXING_ERRORS",
          message: "the subgraph reports indexing errors",
        });
      }
      if (inconclusive) {
        issues.push({
          code: "PINNED_READ_UNAVAILABLE",
          message: pinnedUnavailableMessage(reason),
        });
      }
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
        issues,
        subgraphBlock: block,
        hasIndexingErrors,
        inconclusive,
      };
    }

    return evaluateProjectIntegrity({
      project: snapshot.project,
      activeAttestations: snapshot.activeAttestations,
      onChain: snapshot.onChain,
      watcherSuspended: snapshot.watcherSuspended,
      watcherId: snapshot.project.watcher.id,
      subgraphBlock: block,
      hasIndexingErrors,
      inconclusive,
      inconclusiveReason: reason,
    });
  }

  /** Project, active attestations and chain totals, all read at `block` (or un-pinned). */
  private async integritySnapshot(
    chain: OnChainTotalsReader,
    projectId: string,
    block: number | undefined,
  ): Promise<IntegritySnapshot> {
    const project = await this.fetchProject(projectId, block);
    if (!project) return { project: null };

    const activeAttestations: SubgraphEnergyAttestation[] = [];
    for await (const a of this.iterateActiveKeyset({ projectId }, block)) {
      activeAttestations.push(a);
    }
    const id = BigInt(projectId);
    const [totalGenerated, totalConsumed, lastTimestamp, watcherSuspended] = await Promise.all([
      chain.getTotalGeneratedEnergy(id, block),
      chain.getTotalConsumedEnergy(id, block),
      chain.getProjectLastTimestamp(id, block),
      chain.isWatcherSuspended
        ? chain.isWatcherSuspended(BigInt(project.watcher.id), block).catch((err: unknown) => {
            if (isMissingFunctionRevert(err)) return undefined; // v1 registry: no suspension
            throw err;
          })
        : Promise.resolve(undefined),
    ]);
    return {
      project,
      activeAttestations,
      onChain: { totalGenerated, totalConsumed, lastTimestamp },
      watcherSuspended,
    };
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
    assertPageSize(first, "getDailySnapshots", false);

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
    assertPageSize(first, "iterateDailySnapshots", true, 1);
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
    assertPageSize(first, "getProjectAttesters", false);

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
    assertPageSize(first, "getWatcherAttesters", false);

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
