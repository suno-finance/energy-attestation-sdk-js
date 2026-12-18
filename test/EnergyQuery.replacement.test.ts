import { describe, it, expect, vi, afterEach } from "vitest";
import { EnergyQuery } from "../src/EnergyQuery.js";
import { integrityAlerts } from "../src/analytics.js";
import { ConfigurationError } from "../src/errors.js";
import { Network } from "../src/types.js";

function respond(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "OK",
    json: vi.fn().mockResolvedValue(body),
  };
}

const FROM = "1704085200";
const TO = String(1704085200 + 2 * 86400);

function attestation(id: string, replaced: boolean, readings: string[], energyWh: string) {
  return {
    id,
    fromTimestamp: FROM,
    toTimestamp: TO,
    energyWh,
    attester: "0x1",
    metadataURI: null,
    readings,
    replaced,
    replacedBy: null,
    replaces: null,
    blockTimestamp: "1",
    blockNumber: "1",
    txHash: "0x",
    project: { id: "25", name: "p" },
    energyType: { id: "1", name: "solar_pv" },
  };
}

describe("EnergyQuery replacement-aware helpers", () => {
  afterEach(() => vi.unstubAllGlobals());

  const q = () => new EnergyQuery({ network: Network.POLYGON });

  it("getActiveAttestations forces replaced:false", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond({ data: { energyAttestations: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    await q().getActiveAttestations({ projectId: "25" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.variables.where).toEqual({ project: "25", replaced: false });
  });

  it("iterateActiveAttestations pages with replaced:false", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond({ data: { energyAttestations: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    for await (const _ of q().iterateActiveAttestations({ projectId: "25" })) void _;
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.variables.where.replaced).toBe(false);
  });

  it("getDailyEnergy aggregates active readings in the requested zone and trims by date", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          respond({ data: { energyAttestations: [attestation("a", false, ["7", "9"], "16")] } }),
        ),
    );
    const all = await q().getDailyEnergy("25", { timeZone: "America/Bogota" });
    expect(all.days).toEqual([
      { date: "2024-01-01", wh: 7n },
      { date: "2024-01-02", wh: 9n },
    ]);
    const trimmed = await q().getDailyEnergy("25", {
      timeZone: "America/Bogota",
      dateFrom: "2024-01-02",
    });
    expect(trimmed.days).toEqual([{ date: "2024-01-02", wh: 9n }]);
    expect(trimmed.totalWh).toBe(9n);
  });

  describe("checkProjectIntegrity", () => {
    const projectRow = {
      id: "25",
      name: "p",
      registered: true,
      totalGeneratedWh: "16",
      totalConsumedWh: "0",
      lastToTimestamp: TO,
      metadataURI: null,
      attestationCount: 1,
      createdAt: "1",
      createdAtBlock: "1",
      watcher: { id: "1", name: "w" },
      energyType: { id: "1", name: "solar_pv" },
    };
    const chain = (generated: bigint) => ({
      getTotalGeneratedEnergy: vi.fn().mockResolvedValue(generated),
      getTotalConsumedEnergy: vi.fn().mockResolvedValue(0n),
      getProjectLastTimestamp: vi.fn().mockResolvedValue(BigInt(TO)),
    });

    function stubSubgraph(readings: string[], project: unknown = projectRow, errors = false) {
      const fetchMock = vi.fn().mockImplementation((_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body);
        let data: unknown;
        if (body.query.includes("_meta")) {
          data = { _meta: { block: { number: 1234 }, hasIndexingErrors: errors } };
        } else if (body.query.includes("GetProject(")) {
          data = { project };
        } else {
          data = { energyAttestations: [attestation("a", false, readings, "16")] };
        }
        return Promise.resolve(respond({ data }));
      });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("pins the subgraph and the chain reads to the same block", async () => {
      const fetchMock = stubSubgraph(["7", "9"]);
      const c = chain(16n);
      const report = await q().checkProjectIntegrity(c, "25");
      expect(report.ok).toBe(true);
      expect(report.subgraphBlock).toBe(1234);
      expect(report.hasIndexingErrors).toBe(false);
      const bodies = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body));
      const pinned = bodies.filter((b) => !b.query.includes("_meta"));
      expect(pinned.length).toBeGreaterThan(0);
      for (const b of pinned) expect(b.variables.block).toEqual({ number: 1234 });
      expect(c.getTotalGeneratedEnergy).toHaveBeenCalledWith(25n, 1234);
      expect(c.getTotalConsumedEnergy).toHaveBeenCalledWith(25n, 1234);
      expect(c.getProjectLastTimestamp).toHaveBeenCalledWith(25n, 1234);
    });

    it("reports empty readings and chain mismatch", async () => {
      stubSubgraph([]);
      const report = await q().checkProjectIntegrity(chain(20n), "25");
      const codes = report.issues.map((i) => i.code);
      expect(report.ok).toBe(false);
      expect(codes).toContain("ATTESTATION_READINGS_EMPTY");
      expect(codes).toContain("SUBGRAPH_TOTAL_MISMATCH");
    });

    it("reports indexing errors", async () => {
      stubSubgraph(["7", "9"], projectRow, true);
      const report = await q().checkProjectIntegrity(chain(16n), "25");
      expect(report.hasIndexingErrors).toBe(true);
      expect(report.issues.map((i) => i.code)).toContain("SUBGRAPH_INDEXING_ERRORS");
    });

    it("reports a missing project instead of throwing, with indexing errors", async () => {
      stubSubgraph([], null, true);
      const report = await q().checkProjectIntegrity(chain(0n), "999");
      const codes = report.issues.map((i) => i.code);
      expect(codes).toContain("PROJECT_NOT_FOUND");
      expect(codes).toContain("SUBGRAPH_INDEXING_ERRORS");
      expect(report.subgraphBlock).toBe(1234);
    });

    it("retries once at an older block when the pinned read fails", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy
        .mockRejectedValueOnce(new Error("missing trie node"))
        .mockResolvedValue(16n);
      const report = await q().checkProjectIntegrity(c, "25");
      expect(report.subgraphBlock).toBe(1224);
      expect(report.inconclusive).toBeFalsy();
      expect(report.ok).toBe(true);
    });

    it("falls back to un-pinned reads, inconclusive, without throwing", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockImplementation((_id: bigint, tag?: number) =>
        tag === undefined ? Promise.resolve(20n) : Promise.reject(new Error("header not found")),
      );
      const report = await q().checkProjectIntegrity(c, "25");
      expect(report.inconclusive).toBe(true);
      expect(report.subgraphBlock).toBeUndefined();
      const codes = report.issues.map((i) => i.code);
      expect(codes).toContain("PINNED_READ_UNAVAILABLE");
      expect(codes).toContain("SUBGRAPH_TOTAL_MISMATCH"); // may be a race: do not alert
      expect(report.ok).toBe(false);
    });

    it("an inconclusive report with no mismatch is ok", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockImplementation((_id: bigint, tag?: number) =>
        tag === undefined ? Promise.resolve(16n) : Promise.reject(new Error("header not found")),
      );
      const report = await q().checkProjectIntegrity(c, "25");
      expect(report).toMatchObject({ inconclusive: true, ok: true });
    });

    it("rethrows unrecognised pinned chain errors (timeout, 429) without falling back", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockRejectedValue(new Error("request timeout"));
      await expect(q().checkProjectIntegrity(c, "25")).rejects.toThrow("request timeout");
      expect(c.getTotalGeneratedEnergy).toHaveBeenCalledTimes(1);
    });

    function stubPinnedSubgraphFailure(message: string) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((_u: string, init: { body: string }) => {
          const body = JSON.parse(init.body);
          if (body.query.includes("_meta")) {
            return Promise.resolve(
              respond({ data: { _meta: { block: { number: 1234 }, hasIndexingErrors: false } } }),
            );
          }
          if (body.variables.block) {
            return Promise.resolve(respond({ errors: [{ message }] }));
          }
          const isProject = body.query.includes("GetProject(");
          return Promise.resolve(
            respond({
              data: isProject
                ? { project: { ...projectRowForFallback } }
                : { energyAttestations: [attestation("a", false, ["7", "9"], "16")] },
            }),
          );
        }),
      );
    }
    const projectRowForFallback = {
      id: "25",
      name: "p",
      registered: true,
      totalGeneratedWh: "16",
      totalConsumedWh: "0",
      lastToTimestamp: TO,
      metadataURI: null,
      attestationCount: 1,
      createdAt: "1",
      createdAtBlock: "1",
      watcher: { id: "1", name: "w" },
      energyType: { id: "1", name: "solar_pv" },
    };

    it("falls back when the pinned subgraph query reports an indexer behind the block", async () => {
      stubPinnedSubgraphFailure(
        "Failed to decode `block.number` value: `subgraph has only indexed up to block number 1200`",
      );
      const report = await q().checkProjectIntegrity(chain(16n), "25");
      expect(report.inconclusive).toBe(true);
      const issue = report.issues.find((i) => i.code === "PINNED_READ_UNAVAILABLE");
      expect(issue?.message).toContain("indexer behind");
    });

    it("rethrows an unrecognised pinned subgraph error", async () => {
      stubPinnedSubgraphFailure("store error: connection reset");
      await expect(q().checkProjectIntegrity(chain(16n), "25")).rejects.toThrow(/connection reset/);
    });

    it("throws when the subgraph does not return _meta", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond({ data: { _meta: null } })));
      await expect(q().checkProjectIntegrity(chain(16n), "25")).rejects.toThrow(
        "Subgraph did not return _meta",
      );
    });

    it("rethrows an unrecognised error from the retry at the older block", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy
        .mockRejectedValueOnce(new Error("missing trie node"))
        .mockRejectedValueOnce(new Error("request timeout"));
      await expect(q().checkProjectIntegrity(c, "25")).rejects.toThrow("request timeout");
      expect(c.getTotalGeneratedEnergy).toHaveBeenCalledTimes(2);
    });

    it("recognises a pinned-read failure whose text is only in the nested RPC info", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      const nested = { info: { error: { message: "header not found" } } }; // no top-level message
      c.getTotalGeneratedEnergy.mockImplementation((_id: bigint, tag?: number) =>
        tag === undefined ? Promise.resolve(16n) : Promise.reject(nested),
      );
      const report = await q().checkProjectIntegrity(c, "25");
      expect(report).toMatchObject({ inconclusive: true, ok: true });
    });

    it("reports a missing project with an inconclusive un-pinned read, no indexing errors", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((_u: string, init: { body: string }) => {
          const body = JSON.parse(init.body);
          if (body.query.includes("_meta")) {
            return Promise.resolve(
              respond({ data: { _meta: { block: { number: 1234 }, hasIndexingErrors: false } } }),
            );
          }
          if (body.variables.block) {
            return Promise.resolve(
              respond({
                errors: [{ message: "subgraph has only indexed up to block number 1200" }],
              }),
            );
          }
          return Promise.resolve(
            respond({ data: body.query.includes("GetProject(") ? { project: null } : {} }),
          );
        }),
      );
      const report = await q().checkProjectIntegrity(chain(0n), "999");
      expect(report.ok).toBe(false);
      expect(report.issues.map((i) => i.code)).toEqual([
        "PROJECT_NOT_FOUND",
        "PINNED_READ_UNAVAILABLE",
      ]);
    });

    it("keeps indexing errors and missing project alertable when inconclusive", async () => {
      stubSubgraph([], null, true);
      const c = chain(0n);
      c.getTotalGeneratedEnergy.mockRejectedValue(new Error("missing trie node"));
      // project is null so no chain read happens: still pinned and conclusive
      const r1 = await q().checkProjectIntegrity(c, "999");
      expect(integrityAlerts(r1).map((i) => i.code)).toEqual([
        "PROJECT_NOT_FOUND",
        "SUBGRAPH_INDEXING_ERRORS",
      ]);
    });

    it("integrityAlerts drops value mismatches only when inconclusive", async () => {
      stubSubgraph(["7", "9"], { ...projectRowForFallback, totalGeneratedWh: "1" }, true);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockImplementation((_id: bigint, tag?: number) =>
        tag === undefined ? Promise.resolve(16n) : Promise.reject(new Error("header not found")),
      );
      const inconclusive = await q().checkProjectIntegrity(c, "25");
      expect(inconclusive.inconclusive).toBe(true);
      expect(integrityAlerts(inconclusive).map((i) => i.code)).toEqual([
        "SUBGRAPH_INDEXING_ERRORS",
      ]);
      expect(inconclusive.issues.map((i) => i.code)).toContain("SUBGRAPH_TOTAL_MISMATCH");

      stubSubgraph(["7", "9"], { ...projectRowForFallback, totalGeneratedWh: "1" }, false);
      const conclusive = await q().checkProjectIntegrity(chain(16n), "25");
      expect(integrityAlerts(conclusive).map((i) => i.code)).toContain("SUBGRAPH_TOTAL_MISMATCH");
    });

    it.each([
      "rate limit window not yet available",
      "subgraph deployment not yet available",
      "entity was pruned",
      "wallet not found",
      "blockchain entity was pruned",
      "rate limit state is not available",
      "request history is not available for this key",
      "Blocked: key pruned from allowlist",
      "prepared statement is not available",
      "statement cache was pruned",
      "upstate node is pruned",
      "the indexer is not behind",
      "Indexer allocation closed; you are behind on payments",
      "unknown block explorer",
      "the indexer is behind on payments",
      "Indexer fell behind on fee payments",
    ])("does not treat %j as a pin problem", async (message) => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockRejectedValue(new Error(message));
      await expect(q().checkProjectIntegrity(c, "25")).rejects.toThrow(message);
      expect(c.getTotalGeneratedEnergy).toHaveBeenCalledTimes(1);
    });

    it.each([
      "does not have access to archive state",
      "unknown block",
      "block 0x4d2 not found",
      "required historical state unavailable (reexec=128)",
      "block #123 not found",
      "Block with number 123 not found",
      "No state available for block 0x1",
      "state at block 12 is pruned",
      "block 12 has been pruned",
      "the indexer is behind",
      "unknown block (-32000)",
      "historical state is not available",
      "Failed: data for block number 1234 is therefore not yet available",
    ])("recognises %j as a pin problem", async (message) => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockImplementation((_id: bigint, tag?: number) =>
        tag === undefined ? Promise.resolve(16n) : Promise.reject(new Error(message)),
      );
      const report = await q().checkProjectIntegrity(c, "25");
      expect(report.inconclusive).toBe(true);
    });

    it("never copies error text (RPC URL, key) into the PINNED_READ_UNAVAILABLE message", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockImplementation((_id: bigint, tag?: number) =>
        tag === undefined
          ? Promise.resolve(16n)
          : Promise.reject(
              new Error("missing trie node at https://rpc.x/v2/SECRETKEY (path state)"),
            ),
      );
      const report = await q().checkProjectIntegrity(c, "25");
      const issue = report.issues.find((i) => i.code === "PINNED_READ_UNAVAILABLE");
      expect(issue?.message).toContain("missing trie node");
      expect(issue?.message).not.toMatch(/SECRETKEY|rpc\.x/);
    });

    it("rethrows when even un-pinned reads fail", async () => {
      stubSubgraph(["7", "9"]);
      const c = chain(16n);
      c.getTotalGeneratedEnergy.mockRejectedValue(new Error("rpc down"));
      await expect(q().checkProjectIntegrity(c, "25")).rejects.toThrow("rpc down");
    });
  });

  describe("getDailyEnergy window", () => {
    it("turns dateFrom/dateTo into timestamp filters with a margin and trims unresolved", async () => {
      const inside = attestation("in", false, [], "5"); // energy but no readings, overlaps
      const outside = {
        ...attestation("out", false, [], "5"),
        fromTimestamp: "1600000000",
        toTimestamp: "1600086400",
      };
      const fetchMock = vi
        .fn()
        .mockResolvedValue(respond({ data: { energyAttestations: [inside, outside] } }));
      vi.stubGlobal("fetch", fetchMock);
      const r = await q().getDailyEnergy("25", {
        timeZone: "America/Bogota",
        dateFrom: "2024-01-01",
        dateTo: "2024-01-02",
      });
      const where = JSON.parse(fetchMock.mock.calls[0][1].body).variables.where;
      expect(where.toTimestamp_gte).toBe(String(1704067200 - 86400));
      expect(where.fromTimestamp_lte).toBe(String(1704153600 + 2 * 86400));
      expect(r.unresolved.map((u) => u.id)).toEqual(["in"]);
    });

    it("rejects impossible dates", async () => {
      await expect(q().getDailyEnergy("25", { dateFrom: "2026-02-30" })).rejects.toThrow(
        ConfigurationError,
      );
      await expect(q().getDailyEnergy("25", { dateTo: "2026-13-01" })).rejects.toThrow(
        ConfigurationError,
      );
    });

    it("trims unresolved to the exact local window, not the margin", async () => {
      // Bogota 2024-01-03 = [2024-01-03T05:00Z, 2024-01-04T05:00Z)
      const before = {
        ...attestation("before", false, [], "5"),
        fromTimestamp: String(1704085200), // 2024-01-01T05:00Z
        toTimestamp: String(1704085200 + 86400 + 3600), // ends 2024-01-02T06:00Z (inside margin, before window)
      };
      const touching = {
        ...attestation("touch", false, [], "5"),
        fromTimestamp: String(1704085200 + 86400),
        toTimestamp: String(1704085200 + 2 * 86400 - 3600), // ends before 2024-01-03T05:00Z
      };
      const inside = {
        ...attestation("in", false, [], "5"),
        fromTimestamp: String(1704085200 + 2 * 86400),
        toTimestamp: String(1704085200 + 3 * 86400),
      };
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(respond({ data: { energyAttestations: [before, touching, inside] } })),
      );
      const r = await q().getDailyEnergy("25", {
        timeZone: "America/Bogota",
        dateFrom: "2024-01-03",
        dateTo: "2024-01-03",
      });
      expect(r.unresolved.map((u) => u.id)).toEqual(["in"]);
    });

    it("rejects a malformed date", async () => {
      await expect(q().getDailyEnergy("25", { dateFrom: "01/01/2024" })).rejects.toThrow(
        ConfigurationError,
      );
    });
  });

  describe("iterateActiveAttestations keyset paging", () => {
    function row(i: number, replaced = false) {
      return {
        ...attestation(`0x${i.toString(16).padStart(2, "0")}`, replaced, ["1"], "1"),
        fromTimestamp: String(1000 + i),
      };
    }

    it("pages by fromTimestamp_gt across pages, never by skip", async () => {
      const rows = [1, 2, 3, 4, 5].map((i) => row(i));
      const fetchMock = vi.fn().mockImplementation((_u: string, init: { body: string }) => {
        const v = JSON.parse(init.body).variables;
        const gt = v.where.fromTimestamp_gt as string | undefined;
        const items = rows.filter((r) => gt === undefined || Number(r.fromTimestamp) > Number(gt));
        return Promise.resolve(respond({ data: { energyAttestations: items.slice(0, v.first) } }));
      });
      vi.stubGlobal("fetch", fetchMock);
      const ids: string[] = [];
      for await (const a of q().iterateActiveAttestations({ projectId: "25", first: 2 })) {
        ids.push(a.id);
      }
      expect(ids).toEqual(rows.map((r) => r.id));
      for (const call of fetchMock.mock.calls) {
        expect(JSON.parse(call[1].body).variables.skip).toBe(0);
      }
      expect(fetchMock.mock.calls.length).toBe(3);
    });

    it("does not skip live rows when a replacement lands between pages", async () => {
      // 1..4 active. After page 1 is served, row 1 is replaced: it leaves the active
      // set and its replacement (same fromTimestamp) takes its place.
      let rows = [1, 2, 3, 4].map((i) => row(i));
      let served = 0;
      const fetchMock = vi.fn().mockImplementation((_u: string, init: { body: string }) => {
        const v = JSON.parse(init.body).variables;
        const gt = v.where.fromTimestamp_gt as string | undefined;
        const items = rows.filter((r) => gt === undefined || Number(r.fromTimestamp) > Number(gt));
        const out = items.slice(0, v.first);
        if (++served === 1) rows = [{ ...row(1), id: "0xrepl" }, ...rows.slice(1)];
        return Promise.resolve(respond({ data: { energyAttestations: out } }));
      });
      vi.stubGlobal("fetch", fetchMock);
      const ids: string[] = [];
      for await (const a of q().iterateActiveAttestations({ projectId: "25", first: 2 })) {
        ids.push(a.id);
      }
      // skip paging would have returned 0x01,0x02 then 0x04 (0x03 lost)
      expect(ids).toEqual(["0x01", "0x02", "0x03", "0x04"]);
    });

    it("without projectId walks projects by id_gt then keysets each project; replacement mid-scan is safe", async () => {
      const mk = (project: string, i: number, id: string) => ({
        ...attestation(id, false, ["1"], "1"),
        fromTimestamp: String(1000 + i),
        project: { id: project, name: "p" },
      });
      let rows = [mk("1", 1, "a1"), mk("1", 2, "a2"), mk("1", 3, "a3"), mk("2", 1, "b1")];
      const projects = ["1", "2", "3"];
      let attestationCalls = 0;
      const fetchMock = vi.fn().mockImplementation((_u: string, init: { body: string }) => {
        const { query, variables: v } = JSON.parse(init.body);
        if (query.includes("GetProjectIds")) {
          const gt = v.where.id_gt as string | undefined;
          const items = projects.filter((p) => gt === undefined || p > gt).map((id) => ({ id }));
          return Promise.resolve(respond({ data: { projects: items.slice(0, v.first) } }));
        }
        const gt = v.where.fromTimestamp_gt as string | undefined;
        const items = rows.filter(
          (r) =>
            r.project.id === v.where.project &&
            (gt === undefined || Number(r.fromTimestamp) > Number(gt)),
        );
        // after the first attestation page, a1 is replaced by a random-uid replacement
        if (++attestationCalls === 1) {
          rows = rows.map((r) => (r.id === "a1" ? { ...r, id: "zz-random-uid" } : r));
        }
        return Promise.resolve(respond({ data: { energyAttestations: items.slice(0, v.first) } }));
      });
      vi.stubGlobal("fetch", fetchMock);
      const ids: string[] = [];
      for await (const a of q().iterateActiveAttestations({ first: 2 })) ids.push(a.id);
      // a1 was served before it was replaced; a2, a3 and the other project are not lost
      expect(ids).toEqual(["a1", "a2", "a3", "b1"]);
      for (const call of fetchMock.mock.calls) {
        expect(JSON.parse(call[1].body).variables.skip ?? 0).toBe(0);
      }
    });

    it("honours projectIds order", async () => {
      const fetchMock = vi.fn().mockResolvedValue(respond({ data: { energyAttestations: [] } }));
      vi.stubGlobal("fetch", fetchMock);
      for await (const _ of q().iterateActiveAttestations({ projectIds: ["7", "3"] })) void _;
      const projects = fetchMock.mock.calls.map(
        (c) => JSON.parse(c[1].body).variables.where.project,
      );
      expect(projects).toEqual(["7", "3"]);
    });
  });
});

describe("EnergyQuery credential hygiene", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rejects credentials embedded in the URL", () => {
    expect(
      () => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: "https://u:p@example.com/g" }),
    ).toThrow(ConfigurationError);
  });

  it("rejects non-http(s) schemes", () => {
    expect(
      () => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: "file:///etc/passwd" }),
    ).toThrow(ConfigurationError);
  });

  it("keeps accepting non-absolute strings as 1.2.0 did", () => {
    for (const u of ["/api/subgraph/abc", "api/subgraph/abc", "not a url"]) {
      expect(() => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: u })).not.toThrow();
    }
  });

  it("treats scheme-relative URLs as potentially plain http", () => {
    const mk = (subgraphUrl: string, apiKey?: string) => () =>
      new EnergyQuery({ network: Network.POLYGON, subgraphUrl, apiKey });
    expect(mk("//u:p@example.com/g")).toThrow(ConfigurationError);
    expect(mk("//example.com/g", "k")).toThrow(ConfigurationError);
    expect(mk("/\\example.com/g", "k")).toThrow(ConfigurationError);
    expect(mk("\\\\example.com/g", "k")).toThrow(ConfigurationError);
    for (const sneaky of [
      " //evil.com/g",
      "/\t/evil.com/g",
      "\n//evil.com/g",
      "/\r\n/evil.com/g",
    ]) {
      expect(mk(sneaky, "k")).toThrow(ConfigurationError);
    }
    expect(mk(" //u:p@evil.com/g")).toThrow(ConfigurationError);
    expect(mk("//graph-node:8000/g", "k")).not.toThrow();
    expect(mk("//10.0.0.5/g", "k")).not.toThrow();
    expect(mk("//example.com/g")).not.toThrow(); // no key to leak
    expect(mk("/api/subgraph/x", "k")).not.toThrow();
  });

  it("throws for an apiKey over plain http to a public host only", () => {
    const make = (subgraphUrl: string) => () =>
      new EnergyQuery({ network: Network.POLYGON, subgraphUrl, apiKey: "k" });
    expect(make("http://example.com/g")).toThrow(ConfigurationError);
    expect(make("http://8.8.8.8/g")).toThrow(ConfigurationError);
    expect(make("http://172.32.0.1/g")).toThrow(ConfigurationError);
    for (const ok of [
      "http://localhost:8000/g",
      "http://foo.localhost/g",
      "http://127.0.0.5/g",
      "http://[::1]:8000/g",
      "http://0.0.0.0:8000/g",
      "http://10.1.2.3/g",
      "http://172.16.0.9/g",
      "http://192.168.1.5/g",
      "http://graph-node:8000/g",
      "http://host.docker.internal:8000/g",
    ]) {
      expect(make(ok)).not.toThrow();
    }
    expect(
      () => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: "http://example.com/g" }),
    ).not.toThrow();
  });

  it("rejects an apiKey with whitespace without echoing it", () => {
    try {
      new EnergyQuery({ network: Network.POLYGON, apiKey: "secret key\n" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigurationError);
      expect((e as Error).message).not.toContain("secret");
    }
  });

  it("redacts the apiKey and URL from request errors", async () => {
    const key = "SUPERSECRETKEY123";
    const url = `https://gateway.example.com/api/${key}/subgraphs/id/x`;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error(`getaddrinfo ENOTFOUND ${url} using ${key}`)),
    );
    const query = new EnergyQuery({ network: Network.POLYGON, subgraphUrl: url, apiKey: key });
    await expect(query.getProtocol()).rejects.toThrow(/Subgraph request failed/);
    await expect(query.getProtocol()).rejects.not.toThrow(new RegExp(key));
  });

  it("redacts normalized forms of the key and URL and drops the raw cause", async () => {
    const key = "Key/With+Chars==";
    const url = "https://Gateway.Example.com/api/Key%2FWith+Chars==/subgraphs/id/x";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValue(
          new Error(
            `fail ${encodeURIComponent(key)} https://gateway.example.com/api/Key%2FWith+Chars==/subgraphs/id/x GATEWAY.EXAMPLE.COM`,
          ),
        ),
    );
    const query = new EnergyQuery({ network: Network.POLYGON, subgraphUrl: url, apiKey: key });
    const err = await query.getProtocol().catch((e: Error) => e);
    expect((err as Error).message).not.toMatch(/Key%2FWith|gateway\.example|Chars/i);
    expect((err as Error).cause).toBeUndefined();
  });

  it("keeps a safe error code on request errors", async () => {
    const err = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), {
        code: "ECONNREFUSED",
      }),
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(err));
    const e = (await new EnergyQuery({ network: Network.POLYGON })
      .getProtocol()
      .catch((x: Error) => x)) as Error & { code?: string };
    expect(e.code).toBe("ECONNREFUSED");
    expect(e.message).toContain("[ECONNREFUSED]");
  });

  it("redacts the apiKey from GraphQL error messages", async () => {
    const key = "SUPERSECRETKEY123";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(respond({ errors: [{ message: `bad auth ${key}` }] })),
    );
    const query = new EnergyQuery({ network: Network.POLYGON, apiKey: key });
    await expect(query.getProtocol()).rejects.not.toThrow(new RegExp(key));
  });

  it("turns a non-JSON body into a clear error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: vi.fn().mockRejectedValue(new SyntaxError("Unexpected token <")),
      }),
    );
    await expect(new EnergyQuery({ network: Network.POLYGON }).getProtocol()).rejects.toThrow(
      /non-JSON/,
    );
  });
  const q = () => new EnergyQuery({ network: Network.POLYGON });

  it("does not redact a key shorter than 3 chars and handles a URL with no path", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ab failed at sub.example.com")));
    const query = new EnergyQuery({
      network: Network.POLYGON,
      subgraphUrl: "https://sub.example.com",
      apiKey: "ab",
    });
    const err = (await query.getProtocol().catch((e: Error) => e)) as Error;
    expect(err.message).toContain("ab failed at [redacted]");
    expect(err.message).not.toContain("sub.example.com");
  });

  it("getEnergyTypes sorts ids numerically and keeps rows with equal ids in order", async () => {
    const row = (id: string, name: string) => ({
      id,
      name,
      registered: true,
      totalGeneratedWh: "0",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        respond({
          data: {
            energyTypes: [row("10", "c"), row("2", "first"), row("2", "second"), row("1", "a")],
          },
        }),
      ),
    );
    const names = (await q().getEnergyTypes()).map((t) => t.name);
    expect(names).toEqual(["a", "first", "second", "c"]);
  });

  it("iterateActiveAttestations treats an explicit fromTimestamp/asc order as the default keyset", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond({ data: { energyAttestations: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    const out = [];
    for await (const a of q().iterateActiveAttestations({
      projectId: "25",
      orderBy: "fromTimestamp",
      orderDirection: "asc",
    }))
      out.push(a);
    expect(out).toEqual([]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.variables).toMatchObject({ orderBy: "fromTimestamp", orderDirection: "asc" });
    expect(body.variables.skip).toBe(0);
  });

  it("iterateActiveAttestations pages a custom order with skip", async () => {
    const pages = [
      [attestation("a", false, ["1"], "1"), attestation("b", false, ["1"], "1")],
      [attestation("c", false, ["1"], "1")],
    ];
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(respond({ data: { energyAttestations: pages.shift() } })),
      );
    vi.stubGlobal("fetch", fetchMock);
    const ids: string[] = [];
    for await (const a of q().iterateActiveAttestations({
      projectId: "25",
      first: 1,
      orderBy: "toTimestamp",
      orderDirection: "desc",
    }))
      ids.push(a.id);
    expect(ids).toEqual(["a", "c"]); // each page is trimmed to `first` rows
    const vars = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).variables);
    expect(vars.map((v) => v.skip)).toEqual([0, 1]);
    for (const v of vars) {
      expect(v).toMatchObject({ orderBy: "toTimestamp", orderDirection: "desc", first: 2 });
      expect(v.where.replaced).toBe(false);
    }
  });

  it("getDailyEnergy trims by both dateFrom and dateTo", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          respond({ data: { energyAttestations: [attestation("a", false, ["7", "9"], "16")] } }),
        ),
    );
    const r = await q().getDailyEnergy("25", {
      timeZone: "America/Bogota",
      dateFrom: "2024-01-01",
      dateTo: "2024-01-01",
    });
    expect(r.days).toEqual([{ date: "2024-01-01", wh: 7n }]);
    expect(r.totalWh).toBe(7n);
  });
});
