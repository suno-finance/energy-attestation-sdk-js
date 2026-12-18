import { describe, it, expect } from "vitest";
import {
  aggregateReadingsByDay,
  evaluateProjectIntegrity,
  filterActiveAttestations,
  isActiveAttestation,
  readingStartTimestamp,
  timestampToDate,
  timestampToUtcDate,
  localDayStart,
  pinnedUnavailableMessage,
  type ReadingsAttestation,
} from "../src/analytics.js";
import { ConfigurationError } from "../src/errors.js";

// 2024-01-01T05:00:00Z = 2024-01-01T00:00 in America/Bogota (UTC-5, no DST)
const JAN1_BOGOTA = 1704085200;
const DAY = 86400;

function att(over: Partial<ReadingsAttestation> & { id: string }): ReadingsAttestation {
  return {
    fromTimestamp: String(JAN1_BOGOTA),
    toTimestamp: String(JAN1_BOGOTA + 3 * DAY),
    energyWh: "60",
    readings: ["10", "20", "30"],
    replaced: false,
    ...over,
  };
}

describe("active attestation helpers", () => {
  it("filters replaced attestations", () => {
    const list = [att({ id: "a", replaced: true }), att({ id: "b" })];
    expect(isActiveAttestation({ replaced: true })).toBe(false);
    expect(isActiveAttestation({ replaced: false })).toBe(true);
    expect(filterActiveAttestations(list as { replaced: boolean }[]).length).toBe(1);
  });
});

describe("timestamp helpers", () => {
  it("readingStartTimestamp spreads readings evenly", () => {
    expect(readingStartTimestamp(100, 400, 3, 0)).toBe(100n);
    expect(readingStartTimestamp("100", "400", 3, 2)).toBe(300n);
  });

  it("timestampToUtcDate uses UTC", () => {
    expect(timestampToUtcDate(JAN1_BOGOTA)).toBe("2024-01-01");
    expect(timestampToUtcDate(JAN1_BOGOTA - 1)).toBe("2024-01-01");
    expect(timestampToUtcDate(JAN1_BOGOTA + 19 * 3600)).toBe("2024-01-02");
  });

  it("timestampToDate converts to an IANA zone", () => {
    expect(timestampToDate(JAN1_BOGOTA, "America/Bogota")).toBe("2024-01-01");
    expect(timestampToDate(JAN1_BOGOTA - 1, "America/Bogota")).toBe("2023-12-31");
    expect(timestampToDate(JAN1_BOGOTA - 1)).toBe("2024-01-01");
  });

  it("rejects an unknown time zone", () => {
    expect(() => timestampToDate(0, "Mars/Olympus")).toThrow(ConfigurationError);
  });
});

describe("aggregateReadingsByDay", () => {
  it("daily readings starting 05:00Z map 1:1 to Bogota days", () => {
    const r = aggregateReadingsByDay([att({ id: "a" })], { timeZone: "America/Bogota" });
    expect(r.days).toEqual([
      { date: "2024-01-01", wh: 10n },
      { date: "2024-01-02", wh: 20n },
      { date: "2024-01-03", wh: 30n },
    ]);
    expect(r.totalWh).toBe(60n);
    expect(r.unresolved).toEqual([]);
  });

  it("UTC default reproduces the UTC-day bucket of the start", () => {
    const r = aggregateReadingsByDay([att({ id: "a" })]);
    expect(r.days.map((d) => d.date)).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
  });

  it("hourly readings split a UTC day across two Bogota days", () => {
    // 48 hourly readings of 1 Wh starting 2024-01-01T00:00Z
    const from = JAN1_BOGOTA - 5 * 3600;
    const r = aggregateReadingsByDay(
      [
        att({
          id: "h",
          fromTimestamp: String(from),
          toTimestamp: String(from + 48 * 3600),
          energyWh: "48",
          readings: Array<string>(48).fill("1"),
        }),
      ],
      { timeZone: "America/Bogota" },
    );
    expect(r.days).toEqual([
      { date: "2023-12-31", wh: 5n },
      { date: "2024-01-01", wh: 24n },
      { date: "2024-01-02", wh: 19n },
    ]);
    expect(r.totalWh).toBe(48n);
  });

  it("skips replaced attestations unless includeReplaced", () => {
    const list = [
      att({ id: "old", replaced: true }),
      att({ id: "new", readings: ["1", "1", "1"] }),
    ];
    expect(aggregateReadingsByDay(list).totalWh).toBe(3n);
    expect(aggregateReadingsByDay(list, { includeReplaced: true }).totalWh).toBe(63n);
  });

  it("reports attestations with energy but no readings as unresolved", () => {
    const r = aggregateReadingsByDay([
      att({ id: "e", readings: [], energyWh: "500" }),
      att({ id: "zero", readings: [], energyWh: "0" }),
    ]);
    expect(r.days).toEqual([]);
    expect(r.unresolved).toEqual([
      {
        id: "e",
        energyWh: "500",
        reason: "empty_readings",
        fromTimestamp: String(JAN1_BOGOTA),
        toTimestamp: String(JAN1_BOGOTA + 3 * DAY),
      },
    ]);
  });

  it("reports an inverted period as unresolved", () => {
    const r = aggregateReadingsByDay([att({ id: "bad", toTimestamp: String(JAN1_BOGOTA) })]);
    expect(r.unresolved[0]?.reason).toBe("invalid_period");
    expect(r.unresolved[0]?.fromTimestamp).toBe(String(JAN1_BOGOTA));
    expect(r.unresolved[0]?.toTimestamp).toBe(String(JAN1_BOGOTA));
  });

  it("reports empty readings with a missing/null energyWh as unknown (null), never as 0", () => {
    const { energyWh: _omit, ...noEnergy } = att({ id: "n", readings: [] });
    void _omit;
    const r = aggregateReadingsByDay([
      noEnergy,
      { ...noEnergy, id: "u", energyWh: undefined },
      { ...noEnergy, id: "nul", energyWh: null },
      att({ id: "known0", readings: [], energyWh: "0" }),
    ]);
    expect(r.days).toEqual([]);
    expect(r.totalWh).toBe(0n);
    expect(r.unresolved.map((u) => [u.id, u.energyWh, u.reason])).toEqual([
      ["n", null, "empty_readings"],
      ["u", null, "empty_readings"],
      ["nul", null, "empty_readings"],
    ]);
    expect(r.unresolved[0]).toMatchObject({
      fromTimestamp: String(JAN1_BOGOTA),
      toTimestamp: String(JAN1_BOGOTA + 3 * DAY),
    });
  });

  it("reports an inverted period with unknown energy as null, with its period", () => {
    const { energyWh: _omit, ...noEnergy } = att({ id: "n", toTimestamp: String(JAN1_BOGOTA) });
    void _omit;
    const r = aggregateReadingsByDay([noEnergy]);
    expect(r.unresolved).toEqual([
      {
        id: "n",
        energyWh: null,
        reason: "invalid_period",
        fromTimestamp: String(JAN1_BOGOTA),
        toTimestamp: String(JAN1_BOGOTA),
      },
    ]);
  });

  it("reports an inverted period with a known energyWh as given, not 0", () => {
    const r = aggregateReadingsByDay([
      att({ id: "k", toTimestamp: String(JAN1_BOGOTA), energyWh: "500" }),
    ]);
    expect(r.unresolved).toEqual([
      {
        id: "k",
        energyWh: "500",
        reason: "invalid_period",
        fromTimestamp: String(JAN1_BOGOTA),
        toTimestamp: String(JAN1_BOGOTA),
      },
    ]);
  });

  it("does not parse readings of an invalid-period attestation (no throw)", () => {
    const r = aggregateReadingsByDay([
      att({ id: "bad", toTimestamp: String(JAN1_BOGOTA), readings: ["x1", "y"] }),
    ]);
    expect(r.unresolved.map((u) => [u.id, u.reason])).toEqual([["bad", "invalid_period"]]);
  });

  it("echoes a known energyWh exactly as given", () => {
    const r = aggregateReadingsByDay([att({ id: "e", readings: [], energyWh: " 0500 " })]);
    expect(r.unresolved[0]?.energyWh).toBe(" 0500 ");
  });

  it("throws ConfigurationError (class, not just message) for malformed numbers", () => {
    const call = (a: ReturnType<typeof att>) => () => aggregateReadingsByDay([a]);
    expect(call(att({ id: "x", readings: [], energyWh: "abc" }))).toThrow(ConfigurationError);
    expect(call(att({ id: "x", readings: [], energyWh: "" }))).toThrow(ConfigurationError);
    expect(call(att({ id: "x", toTimestamp: String(JAN1_BOGOTA), energyWh: "1.5" }))).toThrow(
      ConfigurationError,
    );
    expect(call(att({ id: "y", readings: ["1", "x1", "3"] }))).toThrow(ConfigurationError);
    expect(call(att({ id: "y", readings: ["1", "x1", "3"] }))).toThrow(
      /attestation y: readings\[1\] is not an integer/,
    );
  });

  it("treats whitespace-only and negative energyWh as malformed in both unresolved branches", () => {
    const call = (a: ReturnType<typeof att>) => () => aggregateReadingsByDay([a]);
    const inverted = { toTimestamp: String(JAN1_BOGOTA) };
    expect(call(att({ id: "w", readings: [], energyWh: "  " }))).toThrow(ConfigurationError);
    expect(call(att({ id: "w", ...inverted, energyWh: "  " }))).toThrow(ConfigurationError);
    expect(call(att({ id: "n", readings: [], energyWh: "-5" }))).toThrow(ConfigurationError);
    expect(call(att({ id: "n", ...inverted, energyWh: "-5" }))).toThrow(ConfigurationError);
  });

  it("does not parse energyWh when the readings are valid and resolvable", () => {
    const r = aggregateReadingsByDay([att({ id: "ok", energyWh: "not-a-number" })]);
    expect(r.totalWh).toBe(60n);
    expect(r.unresolved).toEqual([]);
  });

  describe("dayAssignment", () => {
    const D0 = Date.UTC(2024, 0, 2) / 1000; // 2024-01-02T00:00Z
    const daily = att({
      id: "d",
      fromTimestamp: String(D0),
      toTimestamp: String(D0 + 3 * DAY),
      readings: ["10", "20", "30"],
    });
    const dates = (o: Parameters<typeof aggregateReadingsByDay>[1]) =>
      aggregateReadingsByDay([daily], o).days.map((d) => `${d.date}=${d.wh}`);

    it("default is start: 00:00Z readings fall on the previous Bogota day", () => {
      expect(dates({ timeZone: "America/Bogota" })).toEqual([
        "2024-01-01=10",
        "2024-01-02=20",
        "2024-01-03=30",
      ]);
      expect(dates({ timeZone: "America/Bogota", dayAssignment: "start" })).toEqual(
        dates({ timeZone: "America/Bogota" }),
      );
    });

    it("midpoint puts them on the day they mostly cover", () => {
      expect(dates({ timeZone: "America/Bogota", dayAssignment: "midpoint" })).toEqual([
        "2024-01-02=10",
        "2024-01-03=20",
        "2024-01-04=30",
      ]);
    });

    it("start and midpoint agree in UTC and Madrid for 00:00Z daily readings", () => {
      for (const timeZone of ["UTC", "Europe/Madrid"]) {
        expect(dates({ timeZone, dayAssignment: "midpoint" })).toEqual(dates({ timeZone }));
      }
    });

    it("midpoint is floor((2i+1)*(to-from)/(2n)) in integer seconds when the span does not divide evenly", () => {
      // span D=3 s, n=4: start offsets floor(i*3/4) = 0,0,1,2; midpoint offsets
      // floor((2i+1)*3/8) = 0,1,1,2. from = 23:59:59 Bogota on Jan 1, so offset 0 is Jan 1 and
      // any offset >= 1 is Jan 2.
      const from = Date.UTC(2024, 0, 2, 4, 59, 59) / 1000;
      const a = att({
        id: "r",
        fromTimestamp: String(from),
        toTimestamp: String(from + 3),
        readings: ["1", "10", "100", "1000"],
      });
      const by = (m: "start" | "midpoint") =>
        aggregateReadingsByDay([a], { timeZone: "America/Bogota", dayAssignment: m }).days.map(
          (d) => `${d.date}=${d.wh}`,
        );
      expect(by("start")).toEqual(["2024-01-01=11", "2024-01-02=1100"]);
      // floor midpoint; a rounding-up midpoint (1,2,2,3) would give Jan 2 = 1111, and
      // start + D/(2n) (= start, since D/(2n) floors to 0) would give the "start" split
      expect(by("midpoint")).toEqual(["2024-01-01=1", "2024-01-02=1110"]);
    });

    it("rejects an unknown dayAssignment", () => {
      expect(() =>
        aggregateReadingsByDay([daily], { dayAssignment: "end" as unknown as "start" }),
      ).toThrow(ConfigurationError);
    });

    it("Madrid follows DST: the 2024-03-31 local day has 23 hourly readings", () => {
      const f = Date.UTC(2024, 2, 30, 22) / 1000;
      const r = aggregateReadingsByDay(
        [
          att({
            id: "m",
            fromTimestamp: String(f),
            toTimestamp: String(f + 48 * 3600),
            readings: Array.from({ length: 48 }, () => "1"),
            energyWh: "48",
          }),
        ],
        { timeZone: "Europe/Madrid" },
      );
      expect(r.days.map((d) => `${d.date}=${d.wh}`)).toEqual([
        "2024-03-30=1",
        "2024-03-31=23",
        "2024-04-01=24",
      ]);
    });
  });

  it("merges several attestations into the same day and sorts ascending", () => {
    const later = att({
      id: "later",
      fromTimestamp: String(JAN1_BOGOTA + DAY),
      toTimestamp: String(JAN1_BOGOTA + 2 * DAY),
      readings: ["5"],
      energyWh: "5",
    });
    const r = aggregateReadingsByDay([later, att({ id: "a" })], { timeZone: "America/Bogota" });
    expect(r.days.map((d) => d.date)).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
    expect(r.days[1]?.wh).toBe(25n);
  });

  it("validates the time zone even with no attestations", () => {
    expect(() => aggregateReadingsByDay([], { timeZone: "Nope/Nope" })).toThrow(ConfigurationError);
  });

  it("handles values beyond Number.MAX_SAFE_INTEGER", () => {
    const big = "90071992547409930000";
    const r = aggregateReadingsByDay([
      att({ id: "big", readings: [big], energyWh: big, toTimestamp: String(JAN1_BOGOTA + DAY) }),
    ]);
    expect(r.totalWh).toBe(BigInt(big));
  });
});

describe("evaluateProjectIntegrity", () => {
  const project = {
    id: "25",
    totalGeneratedWh: "60",
    totalConsumedWh: "0",
    lastToTimestamp: String(JAN1_BOGOTA + 3 * DAY),
    energyType: { id: "1" },
  };
  const onChain = {
    totalGenerated: 60n,
    totalConsumed: 0n,
    lastTimestamp: BigInt(JAN1_BOGOTA + 3 * DAY),
  };

  it("is ok when everything agrees", () => {
    const r = evaluateProjectIntegrity({
      project,
      activeAttestations: [att({ id: "a" })],
      onChain,
    });
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.kind).toBe("generator");
    expect(r.totals.onChainWh).toBe(60n);
  });

  it("flags empty readings on an attestation with energy", () => {
    const r = evaluateProjectIntegrity({
      project,
      activeAttestations: [att({ id: "a", readings: [] })],
      onChain,
    });
    const codes = r.issues.map((i) => i.code);
    expect(r.ok).toBe(false);
    expect(codes).toContain("ATTESTATION_READINGS_EMPTY");
    expect(codes).toContain("READINGS_TOTAL_MISMATCH");
    expect(codes).not.toContain("ACTIVE_ATTESTATIONS_TOTAL_MISMATCH");
  });

  it("does not flag an attestation with zero energy and no readings", () => {
    const r = evaluateProjectIntegrity({
      project,
      activeAttestations: [att({ id: "a" }), att({ id: "z", energyWh: "0", readings: [] })],
      onChain,
    });
    expect(r.issues.map((i) => i.code)).not.toContain("ATTESTATION_READINGS_EMPTY");
    expect(r.ok).toBe(true);
  });

  it("pinnedUnavailableMessage omits the reason when none is given", () => {
    expect(pinnedUnavailableMessage()).not.toContain("(");
    expect(pinnedUnavailableMessage("indexer behind")).toContain("(indexer behind)");
  });

  it("flags readings that do not add up to energyWh", () => {
    const r = evaluateProjectIntegrity({
      project,
      activeAttestations: [att({ id: "a", readings: ["10", "20", "20"] })],
      onChain,
    });
    expect(r.issues.map((i) => i.code)).toContain("ATTESTATION_READINGS_SUM_MISMATCH");
  });

  it("flags subgraph vs chain total and timestamp mismatches", () => {
    const r = evaluateProjectIntegrity({
      project: { ...project, totalGeneratedWh: "50", lastToTimestamp: "1" },
      activeAttestations: [att({ id: "a" })],
      onChain,
    });
    const codes = r.issues.map((i) => i.code);
    expect(codes).toContain("SUBGRAPH_TOTAL_MISMATCH");
    expect(codes).toContain("LAST_TIMESTAMP_MISMATCH");
  });

  it("flags a double counted replacement (active sum above chain)", () => {
    const r = evaluateProjectIntegrity({
      project,
      activeAttestations: [att({ id: "a" }), att({ id: "dup" })],
      onChain,
    });
    expect(r.issues.map((i) => i.code)).toContain("ACTIVE_ATTESTATIONS_TOTAL_MISMATCH");
  });

  it("uses the consumed accumulator for consumer projects", () => {
    const r = evaluateProjectIntegrity({
      project: { ...project, energyType: null, totalGeneratedWh: "0", totalConsumedWh: "60" },
      activeAttestations: [att({ id: "a" })],
      onChain: { ...onChain, totalGenerated: 0n, totalConsumed: 60n },
    });
    expect(r.kind).toBe("consumer");
    expect(r.ok).toBe(true);
  });
});

describe("aggregateReadingsByDay across DST transitions", () => {
  function hourly(startIso: string, count: number): ReadingsAttestation {
    const from = Date.parse(startIso) / 1000;
    return att({
      id: "dst",
      fromTimestamp: String(from),
      toTimestamp: String(from + count * 3600),
      energyWh: String(count),
      readings: Array<string>(count).fill("1"),
    });
  }
  const run = (startIso: string, count: number, timeZone: string) =>
    aggregateReadingsByDay([hourly(startIso, count)], { timeZone }).days;

  it("New York spring forward (2024-03-10) is a 23 hour day", () => {
    expect(run("2024-03-10T05:00:00Z", 24, "America/New_York")).toEqual([
      { date: "2024-03-10", wh: 23n },
      { date: "2024-03-11", wh: 1n },
    ]);
  });

  it("New York fall back (2024-11-03) is a 25 hour day", () => {
    expect(run("2024-11-03T04:00:00Z", 26, "America/New_York")).toEqual([
      { date: "2024-11-03", wh: 25n },
      { date: "2024-11-04", wh: 1n },
    ]);
  });

  it("Madrid spring forward (2024-03-31) is a 23 hour day", () => {
    expect(run("2024-03-30T23:00:00Z", 24, "Europe/Madrid")).toEqual([
      { date: "2024-03-31", wh: 23n },
      { date: "2024-04-01", wh: 1n },
    ]);
  });

  it("Madrid fall back (2024-10-27) is a 25 hour day", () => {
    expect(run("2024-10-26T22:00:00Z", 26, "Europe/Madrid")).toEqual([
      { date: "2024-10-27", wh: 25n },
      { date: "2024-10-28", wh: 1n },
    ]);
  });
});

describe("localDayStart", () => {
  const t = (iso: string) => BigInt(Date.parse(iso) / 1000);
  it("rejects impossible dates", () => {
    expect(() => localDayStart("2026-02-30", "America/Bogota")).toThrow(ConfigurationError);
    expect(() => localDayStart("2026-13-01")).toThrow(ConfigurationError);
  });

  it("finds local midnight across DST and offsets", () => {
    expect(localDayStart("2024-01-03", "America/Bogota")).toBe(t("2024-01-03T05:00:00Z"));
    expect(localDayStart("2024-03-10", "America/New_York")).toBe(t("2024-03-10T05:00:00Z"));
    expect(localDayStart("2024-03-11", "America/New_York")).toBe(t("2024-03-11T04:00:00Z"));
    expect(localDayStart("2024-03-31", "Europe/Madrid")).toBe(t("2024-03-30T23:00:00Z"));
    expect(localDayStart("2024-01-03")).toBe(t("2024-01-03T00:00:00Z"));
  });
});
