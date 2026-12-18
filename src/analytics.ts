import { ConfigurationError } from "./errors.js";
import type { SubgraphEnergyAttestation } from "./query-types.js";

/**
 * Time zone of the subgraph `DailyEnergySnapshot` buckets.
 *
 * Snapshot days are **UTC calendar days** (`date` = `YYYY-MM-DD` of the UTC day
 * that contains the start of a reading). They are NOT local days: a project in
 * Colombia (UTC-5) sees its local day split across two UTC snapshots. Use
 * {@link aggregateReadingsByDay} to build local-day series from the attestation
 * readings instead.
 */
export const DAILY_SNAPSHOT_TIME_ZONE = "UTC";

/** The attestation fields the aggregation helpers need (a subset of `SubgraphEnergyAttestation`). */
export type ReadingsAttestation = Pick<
  SubgraphEnergyAttestation,
  "id" | "fromTimestamp" | "toTimestamp" | "energyWh" | "readings"
> &
  Partial<Pick<SubgraphEnergyAttestation, "replaced">>;

/** Energy of one calendar day in the requested time zone. */
export interface DailyEnergy {
  /** `YYYY-MM-DD` in the requested time zone */
  date: string;
  /** Watt-hours of every reading that starts on that day */
  wh: bigint;
}

export type UnresolvedReason =
  /** The attestation carries energy but the subgraph has no readings for it, so it cannot be split into days. */
  | "empty_readings"
  /** `toTimestamp <= fromTimestamp`, the reading start times are undefined. */
  | "invalid_period";

export interface UnresolvedAttestation {
  id: string;
  /**
   * The attestation's `energyWh` echoed exactly as given, or `null` when the input had none
   * (unknown energy: it is NOT zero).
   */
  energyWh: string | null;
  reason: UnresolvedReason;
  /**
   * Start of the attestation's period (Unix seconds as a string), so a consumer can spread it.
   */
  fromTimestamp: string;
  /**
   * Exclusive end of the attestation's period (Unix seconds as a string).
   */
  toTimestamp: string;
}

/**
 * Input of {@link aggregateReadingsByDay}: a {@link ReadingsAttestation} whose `energyWh` may be
 * missing or `null`. It is only read for attestations that end up in `unresolved`: a missing
 * value there means "unknown energy" and is reported as `energyWh: null`, never as 0.
 */
export type AggregateReadingsInput = Omit<ReadingsAttestation, "energyWh"> & {
  energyWh?: string | null;
};

export interface AggregateReadingsOptions {
  /**
   * IANA time zone name, e.g. `"America/Bogota"`. Default: `"UTC"`, which matches the
   * subgraph's daily snapshots when the period divides evenly by the reading count (always the
   * case for attestations the resolver produces; the subgraph uses `from + i * floor(span / n)`,
   * this SDK `from + floor(i * span / n)`). Attestations without consistent readings are listed in
   * `unresolved` here, whereas the subgraph spreads them proportionally.
   */
  timeZone?: string;
  /**
   * Include attestations flagged `replaced: true`. Default: `false`, because a
   * replaced attestation is superseded by its replacement and counting both
   * double counts the energy.
   */
  includeReplaced?: boolean;
  /**
   * Which instant of a reading decides its day. `"start"` (default, the subgraph's rule): the
   * local day containing the reading's start. `"midpoint"`: the local day containing
   * `from + floor((2i+1)*(to-from)/(2n))` in integer seconds (reading `i` of `n`), which puts e.g. a daily reading that
   * starts at 00:00 UTC on the day it mostly covers in a time zone west of UTC. Either way a reading
   * is never split across days. Only `"start"` reconciles with `getDailySnapshots`.
   */
  dayAssignment?: "start" | "midpoint";
}

export interface AggregateReadingsResult {
  /** Days in ascending order. Days without readings are not included. */
  days: DailyEnergy[];
  /** Sum of `days[].wh` */
  totalWh: bigint;
  /**
   * Attestations that could not be split into days. Their energy is NOT part
   * of `days`/`totalWh`; surface it to the user instead of dropping it silently. An attestation
   * with no readings and an unknown (missing/null) `energyWh` is listed too, with `energyWh: null`.
   */
  unresolved: UnresolvedAttestation[];
}

/** `true` unless the attestation has been superseded by a replacement. */
export function isActiveAttestation(attestation: { replaced: boolean }): boolean {
  return !attestation.replaced;
}

/**
 * Drops replaced attestations. Use it on any list fetched without the
 * `replaced: false` filter before summing energy.
 */
export function filterActiveAttestations<T extends { replaced: boolean }>(attestations: T[]): T[] {
  return attestations.filter(isActiveAttestation);
}

/** Start of reading `index` (Unix seconds): `from + index * (to - from) / count`. */
export function readingStartTimestamp(
  fromTimestamp: bigint | number | string,
  toTimestamp: bigint | number | string,
  readingCount: number,
  index: number,
): bigint {
  const from = BigInt(fromTimestamp);
  const to = BigInt(toTimestamp);
  return from + (BigInt(index) * (to - from)) / BigInt(readingCount);
}

/** `YYYY-MM-DD` of the UTC day containing a Unix timestamp (seconds). Same rule as the subgraph. */
export function timestampToUtcDate(timestamp: bigint | number | string): string {
  const ms = Number(BigInt(timestamp) * 1000n);
  return new Date(ms).toISOString().slice(0, 10);
}

/** Unix seconds of `YYYY-MM-DD` 00:00 UTC. Rejects impossible dates such as 2026-02-30. */
export function dayStartUtc(date: string): bigint {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const ms = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  const d = new Date(ms);
  if (
    !m ||
    Number.isNaN(ms) ||
    d.getUTCFullYear() !== Number(m[1]) ||
    d.getUTCMonth() !== Number(m[2]) - 1 ||
    d.getUTCDate() !== Number(m[3])
  ) {
    throw new ConfigurationError(`invalid date "${date}", expected a real YYYY-MM-DD date`);
  }
  return BigInt(ms / 1000);
}

/**
 * Unix seconds of the first instant of the local calendar day `date`
 * (`YYYY-MM-DD`) in an IANA time zone. DST-safe (binary search on the zone's
 * own date formatting).
 */
export function localDayStart(date: string, timeZone = "UTC"): bigint {
  const guess = dayStartUtc(date);
  let lo = guess - 15n * 3600n; // surely before the local midnight (offsets are within +-14h)
  let hi = guess + 15n * 3600n; // surely on or after it
  // invariant: timestampToDate(lo) < date <= timestampToDate(hi)
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (timestampToDate(mid, timeZone) < date) lo = mid;
    else hi = mid;
  }
  return hi;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getDayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    } catch {
      throw new ConfigurationError(`Unknown IANA time zone: ${timeZone}`);
    }
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/** `YYYY-MM-DD` of the calendar day containing a Unix timestamp (seconds) in an IANA time zone. */
export function timestampToDate(timestamp: bigint | number | string, timeZone = "UTC"): string {
  const formatter = getDayFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(Number(BigInt(timestamp) * 1000n)));
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year.padStart(4, "0")}-${month}-${day}`;
}

/**
 * Validates and echoes `energyWh` of an attestation that is about to be reported as unresolved.
 * Returns `null` when unknown (missing/null). Throws `ConfigurationError` for a malformed value;
 * the empty string, a whitespace-only string and a negative value are malformed (JS `BigInt("")`
 * would silently be 0). Valid values are echoed
 * exactly as given.
 */
function unresolvedEnergy(attestation: {
  id: string;
  energyWh?: string | null;
}): { wh: bigint; echo: string } | null {
  const value = attestation.energyWh;
  if (value === undefined || value === null) return null;
  try {
    if (typeof value === "string" && value.trim() === "") throw new Error("empty");
    const wh = BigInt(value);
    if (wh < 0n) throw new Error("negative");
    return { wh, echo: String(value) };
  } catch {
    throw new ConfigurationError(
      `attestation ${attestation.id}: energyWh is not an integer (${JSON.stringify(value)})`,
    );
  }
}

/** Validates the options shared by `aggregateReadingsByDay` and `EnergyQuery.getDailyEnergy`. */
export function validateAggregateOptions(options: {
  timeZone?: string;
  dayAssignment?: string;
}): void {
  getDayFormatter(options.timeZone ?? "UTC");
  const d = options.dayAssignment ?? "start";
  if (d !== "start" && d !== "midpoint") {
    throw new ConfigurationError(`dayAssignment must be "start" or "midpoint"`);
  }
}

/**
 * Aggregates attestation readings into calendar days of an arbitrary IANA time
 * zone (e.g. `America/Bogota`).
 *
 * Reading `i` of an attestation with `n` readings starts at
 * `fromTimestamp + i * (toTimestamp - fromTimestamp) / n` and is assigned, in
 * full, to the local day that contains its start (or, with
 * `dayAssignment: "midpoint"`, its midpoint). A reading that straddles local
 * midnight is therefore not split. The default is the subgraph's rule: a
 * reading starting at 00:00 UTC belongs to the PREVIOUS local day west of UTC.
 * The day is read from the zone's own calendar, so DST shifts are followed
 * (a local day can have 23 or 25 hours).
 *
 * `energyWh` is only read for attestations that end up in `unresolved`; valid readings with a
 * malformed `energyWh` aggregate fine. With no readings, an attestation whose `energyWh` is
 * missing/null is reported as `empty_readings` with `energyWh: null` (unknown, not zero); one
 * with a known `energyWh` of 0 is not reported. `""`, whitespace-only and negative values are malformed. `energyWh` is echoed as given.
 *
 * Replaced attestations are skipped unless `includeReplaced` is set. An
 * attestation with energy but no `readings` cannot be resolved and is reported
 * in `unresolved` rather than spread uniformly.
 *
 * @throws {ConfigurationError} If `timeZone` is not a valid IANA zone, `dayAssignment` is
 *   unknown, a reading is not an integer, or the `energyWh` of an unresolved attestation is not.
 */
export function aggregateReadingsByDay(
  attestations: AggregateReadingsInput[],
  options: AggregateReadingsOptions = {},
): AggregateReadingsResult {
  validateAggregateOptions(options); // fail fast, even with no attestations
  const timeZone = options.timeZone ?? "UTC";
  const dayAssignment = options.dayAssignment ?? "start";

  const byDay = new Map<string, bigint>();
  const unresolved: UnresolvedAttestation[] = [];

  for (const attestation of attestations) {
    if (attestation.replaced && !options.includeReplaced) continue;

    const n = attestation.readings.length;
    if (n === 0) {
      const energy = unresolvedEnergy(attestation);
      if (energy === null || energy.wh > 0n) {
        unresolved.push({
          id: attestation.id,
          energyWh: energy === null ? null : energy.echo,
          reason: "empty_readings",
          fromTimestamp: String(attestation.fromTimestamp),
          toTimestamp: String(attestation.toTimestamp),
        });
      }
      continue;
    }

    const from = BigInt(attestation.fromTimestamp);
    const to = BigInt(attestation.toTimestamp);
    if (to <= from) {
      const energy = unresolvedEnergy(attestation);
      unresolved.push({
        id: attestation.id,
        energyWh: energy === null ? null : energy.echo,
        reason: "invalid_period",
        fromTimestamp: String(attestation.fromTimestamp),
        toTimestamp: String(attestation.toTimestamp),
      });
      continue;
    }

    attestation.readings.forEach((reading, i) => {
      const at =
        dayAssignment === "start"
          ? readingStartTimestamp(from, to, n, i)
          : from + (BigInt(2 * i + 1) * (to - from)) / BigInt(2 * n);
      const date = timestampToDate(at, timeZone);
      let wh: bigint;
      try {
        wh = BigInt(reading);
      } catch {
        throw new ConfigurationError(
          `attestation ${attestation.id}: readings[${i}] is not an integer (${String(reading)})`,
        );
      }
      byDay.set(date, (byDay.get(date) ?? 0n) + wh);
    });
  }

  const days = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1)) // Map keys are unique: never equal
    .map(([date, wh]) => ({ date, wh }));
  let totalWh = 0n;
  for (const d of days) totalWh += d.wh;

  return { days, totalWh, unresolved };
}

// ---------------------------------------------------------------------------
// Integrity check: subgraph vs on-chain registry
// ---------------------------------------------------------------------------

/** What the integrity check needs from the chain. `EnergySDK.read` satisfies it. */
export interface OnChainTotalsReader {
  /** `blockTag` pins the read to a block so it can be compared with a pinned subgraph query. */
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
  /**
   * Optional (registry v2+). When present, `checkProjectIntegrity` reads the project's
   * watcher suspension flag and reports it. A reader without it, or a v1 registry on which
   * the call reverts with no data, simply leaves `watcherSuspended` undefined.
   */
  isWatcherSuspended?(
    watcherId: number | bigint,
    blockTag?: number | bigint | string,
  ): Promise<boolean>;
}

export type IntegrityIssueCode =
  /** The project does not exist in the subgraph. */
  | "PROJECT_NOT_FOUND"
  /** Subgraph project total differs from the registry accumulator. */
  | "SUBGRAPH_TOTAL_MISMATCH"
  /** Sum of the active attestations' `energyWh` differs from the registry accumulator. */
  | "ACTIVE_ATTESTATIONS_TOTAL_MISMATCH"
  /** Sum of the active attestations' `readings` differs from the registry accumulator. */
  | "READINGS_TOTAL_MISMATCH"
  /** An attestation's `readings` do not add up to its `energyWh`. */
  | "ATTESTATION_READINGS_SUM_MISMATCH"
  /** An attestation has energy but the subgraph holds no readings for it. */
  | "ATTESTATION_READINGS_EMPTY"
  /** Subgraph `lastToTimestamp` differs from the registry's last timestamp. */
  | "LAST_TIMESTAMP_MISMATCH"
  /** The subgraph reports indexing errors: its data cannot be trusted. */
  | "SUBGRAPH_INDEXING_ERRORS"
  /**
   * Informational: reads pinned to one block failed and the comparison ran
   * un-pinned (`inconclusive`), so a mismatch may be a race. Does not make `ok` false.
   */
  | "PINNED_READ_UNAVAILABLE"
  /**
   * Informational (registry v2+): the project's watcher is suspended by the registry owner.
   * New attestations are blocked and indexers exclude the watcher from protocol-wide
   * figures; the project's own data and totals are unchanged and still compared. Does not
   * make `ok` false and is not returned by `integrityAlerts`; read `report.watcherSuspended`.
   */
  | "WATCHER_SUSPENDED";

/** Informational codes: never make `ok` false and never alert. */
const INFORMATIONAL_CODES: ReadonlySet<IntegrityIssueCode> = new Set([
  "PINNED_READ_UNAVAILABLE",
  "WATCHER_SUSPENDED",
]);

export interface IntegrityIssue {
  code: IntegrityIssueCode;
  message: string;
  /** Attestation UID when the issue concerns one attestation */
  attestationId?: string;
  /** Value found in the subgraph (as decimal string) */
  subgraph?: string;
  /** Value found on-chain (as decimal string) */
  onChain?: string;
}

export interface ProjectIntegrityReport {
  projectId: string;
  /** `true` when no issue was found */
  ok: boolean;
  /** Which on-chain accumulator applies: consumer projects accumulate consumed energy. */
  kind: "generator" | "consumer";
  totals: {
    onChainWh: bigint;
    subgraphProjectWh: bigint;
    activeAttestationsWh: bigint;
    activeReadingsWh: bigint;
  };
  activeAttestationCount: number;
  issues: IntegrityIssue[];
  /** Block both the subgraph and the chain were read at (set by `checkProjectIntegrity`). */
  subgraphBlock?: number;
  hasIndexingErrors?: boolean;
  /**
   * `true` when the reads could not be pinned to one block: mismatches may be a
   * race. `ok` ignores the informational `PINNED_READ_UNAVAILABLE` issue. Use
   * `integrityAlerts(report)` to decide what to alert on.
   */
  inconclusive?: boolean;
  /**
   * `true` when the project's watcher is suspended at the compared block (registry v2+),
   * `false` when it is not, `undefined` when unknown (the reader has no
   * `isWatcherSuspended`, the registry is v1, or the project was not found).
   */
  watcherSuspended?: boolean;
}

/** Message of the informational `PINNED_READ_UNAVAILABLE` issue. */
export function pinnedUnavailableMessage(reason?: string): string {
  return `reads pinned to a common block were unavailable${reason ? ` (${reason})` : ""}; value mismatches could not be verified at one block and may be a race`;
}

/** Value comparisons that are unreliable when the reads were not pinned to one block. */
const VALUE_MISMATCH_CODES: ReadonlySet<IntegrityIssueCode> = new Set([
  "SUBGRAPH_TOTAL_MISMATCH",
  "ACTIVE_ATTESTATIONS_TOTAL_MISMATCH",
  "READINGS_TOTAL_MISMATCH",
  "LAST_TIMESTAMP_MISMATCH",
]);

/**
 * The issues a monitor should alert on:
 * - always: `PROJECT_NOT_FOUND`, `SUBGRAPH_INDEXING_ERRORS` and the per-attestation
 *   `ATTESTATION_READINGS_*` issues (they do not depend on a block-consistent read);
 * - the subgraph-vs-chain value mismatches only when the report is not `inconclusive`;
 * - never the informational `PINNED_READ_UNAVAILABLE` and `WATCHER_SUSPENDED`. Alert
 *   separately if `inconclusive` persists for N consecutive runs; a suspension is visible
 *   in `report.watcherSuspended`.
 */
export function integrityAlerts(report: ProjectIntegrityReport): IntegrityIssue[] {
  return report.issues.filter((i) => {
    if (INFORMATIONAL_CODES.has(i.code)) return false;
    if (report.inconclusive && VALUE_MISMATCH_CODES.has(i.code)) return false;
    return true;
  });
}

/** Inputs of {@link evaluateProjectIntegrity}; all already fetched. */
export interface ProjectIntegrityInput {
  project: {
    id: string;
    totalGeneratedWh: string;
    totalConsumedWh: string;
    lastToTimestamp: string;
    energyType: { id: string } | null;
  };
  /** Active attestations only (`replaced: false`). */
  activeAttestations: ReadingsAttestation[];
  onChain: {
    totalGenerated: bigint;
    totalConsumed: bigint;
    lastTimestamp: bigint;
  };
  subgraphBlock?: number;
  hasIndexingErrors?: boolean;
  /** Set when the comparison could not be pinned to a common block. */
  inconclusive?: boolean;
  /** Fixed label (never matched error text) of why the pinned read was unavailable, e.g. `missing trie node`. */
  inconclusiveReason?: string;
  /** Suspension flag of the project's watcher (registry v2+); `undefined` when unknown. */
  watcherSuspended?: boolean;
  /** Watcher id, used only in the `WATCHER_SUSPENDED` message. */
  watcherId?: string;
}

/**
 * Pure comparison of a project's subgraph data with its on-chain accumulators.
 * Reports every mismatch instead of throwing, so callers can alert on it.
 */
export function evaluateProjectIntegrity(input: ProjectIntegrityInput): ProjectIntegrityReport {
  const { project, activeAttestations, onChain } = input;
  const kind = project.energyType === null ? "consumer" : "generator";
  const onChainWh = kind === "consumer" ? onChain.totalConsumed : onChain.totalGenerated;
  const subgraphProjectWh = BigInt(
    kind === "consumer" ? project.totalConsumedWh : project.totalGeneratedWh,
  );

  const issues: IntegrityIssue[] = [];
  let activeAttestationsWh = 0n;
  let activeReadingsWh = 0n;

  for (const attestation of activeAttestations) {
    const energy = BigInt(attestation.energyWh);
    activeAttestationsWh += energy;
    let readingsSum = 0n;
    for (const r of attestation.readings) readingsSum += BigInt(r);
    activeReadingsWh += readingsSum;

    if (attestation.readings.length === 0) {
      if (energy > 0n) {
        issues.push({
          code: "ATTESTATION_READINGS_EMPTY",
          message: `attestation ${attestation.id} has ${energy} Wh but no readings in the subgraph`,
          attestationId: attestation.id,
          subgraph: "0",
          onChain: energy.toString(),
        });
      }
    } else if (readingsSum !== energy) {
      issues.push({
        code: "ATTESTATION_READINGS_SUM_MISMATCH",
        message: `attestation ${attestation.id}: readings sum ${readingsSum} Wh != energyWh ${energy}`,
        attestationId: attestation.id,
        subgraph: readingsSum.toString(),
        onChain: energy.toString(),
      });
    }
  }

  if (subgraphProjectWh !== onChainWh) {
    issues.push({
      code: "SUBGRAPH_TOTAL_MISMATCH",
      message: `subgraph project total ${subgraphProjectWh} Wh != on-chain ${onChainWh} Wh`,
      subgraph: subgraphProjectWh.toString(),
      onChain: onChainWh.toString(),
    });
  }
  if (activeAttestationsWh !== onChainWh) {
    issues.push({
      code: "ACTIVE_ATTESTATIONS_TOTAL_MISMATCH",
      message: `sum of active attestations ${activeAttestationsWh} Wh != on-chain ${onChainWh} Wh`,
      subgraph: activeAttestationsWh.toString(),
      onChain: onChainWh.toString(),
    });
  }
  if (activeReadingsWh !== onChainWh) {
    issues.push({
      code: "READINGS_TOTAL_MISMATCH",
      message: `sum of active attestation readings ${activeReadingsWh} Wh != on-chain ${onChainWh} Wh`,
      subgraph: activeReadingsWh.toString(),
      onChain: onChainWh.toString(),
    });
  }
  if (BigInt(project.lastToTimestamp) !== onChain.lastTimestamp) {
    issues.push({
      code: "LAST_TIMESTAMP_MISMATCH",
      message: `subgraph lastToTimestamp ${project.lastToTimestamp} != on-chain ${onChain.lastTimestamp}`,
      subgraph: project.lastToTimestamp,
      onChain: onChain.lastTimestamp.toString(),
    });
  }

  if (input.hasIndexingErrors) {
    issues.push({
      code: "SUBGRAPH_INDEXING_ERRORS",
      message: "the subgraph reports indexing errors",
    });
  }

  if (input.inconclusive) {
    issues.push({
      code: "PINNED_READ_UNAVAILABLE",
      message: pinnedUnavailableMessage(input.inconclusiveReason),
    });
  }

  if (input.watcherSuspended) {
    issues.push({
      code: "WATCHER_SUSPENDED",
      message: `watcher${input.watcherId === undefined ? "" : ` ${input.watcherId}`} is suspended by the registry owner: no new attestations, and indexers exclude it from protocol-wide figures; this project's own data is unchanged`,
    });
  }

  return {
    projectId: project.id,
    ok: issues.every((i) => INFORMATIONAL_CODES.has(i.code)),
    watcherSuspended: input.watcherSuspended,
    inconclusive: input.inconclusive,
    subgraphBlock: input.subgraphBlock,
    hasIndexingErrors: input.hasIndexingErrors,
    kind,
    totals: { onChainWh, subgraphProjectWh, activeAttestationsWh, activeReadingsWh },
    activeAttestationCount: activeAttestations.length,
    issues,
  };
}
