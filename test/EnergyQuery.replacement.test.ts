import { describe, it, expect, vi, afterEach } from "vitest";
import { EnergyQuery } from "../src/EnergyQuery.js";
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

    function stubSubgraph(readings: string[]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((_url: string, init: { body: string }) => {
          const isProject = init.body.includes("GetProject(");
          return Promise.resolve(
            respond({
              data: isProject
                ? { project: projectRow }
                : { energyAttestations: [attestation("a", false, readings, "16")] },
            }),
          );
        }),
      );
    }

    it("reports ok when subgraph and chain agree", async () => {
      stubSubgraph(["7", "9"]);
      const report = await q().checkProjectIntegrity(chain(16n), "25");
      expect(report.ok).toBe(true);
    });

    it("reports empty readings and chain mismatch", async () => {
      stubSubgraph([]);
      const report = await q().checkProjectIntegrity(chain(20n), "25");
      const codes = report.issues.map((i) => i.code);
      expect(report.ok).toBe(false);
      expect(codes).toContain("ATTESTATION_READINGS_EMPTY");
      expect(codes).toContain("SUBGRAPH_TOTAL_MISMATCH");
    });

    it("reports a missing project instead of throwing", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond({ data: { project: null } })));
      const report = await q().checkProjectIntegrity(chain(0n), "999");
      expect(report.issues[0]?.code).toBe("PROJECT_NOT_FOUND");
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

  it("rejects non-http(s) schemes and garbage", () => {
    expect(
      () => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: "file:///etc/passwd" }),
    ).toThrow(ConfigurationError);
    expect(() => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: "not a url" })).toThrow(
      ConfigurationError,
    );
  });

  it("allows root-relative proxy URLs", () => {
    expect(
      () => new EnergyQuery({ network: Network.POLYGON, subgraphUrl: "/api/subgraph/abc" }),
    ).not.toThrow();
  });

  it("refuses to send an apiKey over plain http except to localhost", () => {
    expect(
      () =>
        new EnergyQuery({
          network: Network.POLYGON,
          subgraphUrl: "http://example.com/g",
          apiKey: "k",
        }),
    ).toThrow(ConfigurationError);
    expect(
      () =>
        new EnergyQuery({
          network: Network.POLYGON,
          subgraphUrl: "http://localhost:8000/g",
          apiKey: "k",
        }),
    ).not.toThrow();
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
});
