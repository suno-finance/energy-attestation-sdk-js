import { describe, it, expect, vi, afterEach } from "vitest";
import { EnergyQuery } from "../src/EnergyQuery.js";
import { Network } from "../src/types.js";
import { ConfigurationError, ContractRevertError, TransactionError } from "../src/errors.js";
import { AttestationModule } from "../src/modules/AttestationModule.js";
import { sendTx } from "../src/utils/transaction.js";
import { createMockContext, encodeRegistryError, getMock } from "./helpers/mocks.js";

function fetchReturning(data: unknown) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: "OK",
    json: vi.fn().mockResolvedValue({ data }),
  });
}

const EMPTY = {
  watchers: [],
  projects: [],
  energyAttestations: [],
  dailyEnergySnapshots: [],
  projectAttesters: [],
  watcherAttesters: [],
  energyTypes: [],
};

const query = () => new EnergyQuery({ network: Network.AMOY });

afterEach(() => vi.unstubAllGlobals());

describe("page size validation", () => {
  const paged: [string, (first: number) => Promise<unknown>][] = [
    ["getWatchers", (first) => query().getWatchers({ first })],
    ["getProjects", (first) => query().getProjects({ first })],
    ["getAttestations", (first) => query().getAttestations({ first })],
    ["getActiveAttestations", (first) => query().getActiveAttestations({ first })],
    [
      "iterateWatchers",
      async (first) => {
        for await (const _ of query().iterateWatchers({ first })) void _;
      },
    ],
    [
      "iterateProjects",
      async (first) => {
        for await (const _ of query().iterateProjects({ first })) void _;
      },
    ],
    [
      "iterateAttestations",
      async (first) => {
        for await (const _ of query().iterateAttestations({ first })) void _;
      },
    ],
    [
      "iterateActiveAttestations (one project)",
      async (first) => {
        for await (const _ of query().iterateActiveAttestations({ projectId: "1", first })) void _;
      },
    ],
    [
      "iterateActiveAttestations (all projects)",
      async (first) => {
        for await (const _ of query().iterateActiveAttestations({ first })) void _;
      },
    ],
    [
      "iterateDailySnapshots",
      async (first) => {
        for await (const _ of query().iterateDailySnapshots({ projectId: "1", first })) void _;
      },
    ],
  ];

  it.each(paged)("%s rejects first above 999 before any request", async (_name, call) => {
    const fetch = fetchReturning(EMPTY);
    vi.stubGlobal("fetch", fetch);
    await expect(call(1000)).rejects.toThrow(ConfigurationError);
    await expect(call(1000)).rejects.toThrow(/between [01] and 999/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(paged)("%s accepts first = 999 and asks for 1000 rows", async (_name, call) => {
    const fetch = fetchReturning(EMPTY);
    vi.stubGlobal("fetch", fetch);
    await expect(call(999)).resolves.not.toThrow();
    const sent = JSON.parse(fetch.mock.calls[0][1].body as string) as {
      variables: { first: number };
    };
    expect(sent.variables.first).toBe(1000);
  });

  it("rejects a non-integer or negative first", async () => {
    vi.stubGlobal("fetch", fetchReturning(EMPTY));
    await expect(query().getWatchers({ first: 1.5 })).rejects.toThrow(ConfigurationError);
    await expect(query().getProjects({ first: -1 })).rejects.toThrow(ConfigurationError);
  });

  it.each(paged.filter(([name]) => name.startsWith("iterate")))(
    "%s rejects first = 0 (it would never advance)",
    async (_name, call) => {
      const fetch = fetchReturning(EMPTY);
      vi.stubGlobal("fetch", fetch);
      await expect(call(0)).rejects.toThrow(/between 1 and 999/);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("single-page getters still accept first = 0 (an empty page)", async () => {
    vi.stubGlobal("fetch", fetchReturning(EMPTY));
    await expect(query().getWatchers({ first: 0 })).resolves.toEqual({ items: [], hasMore: false });
  });

  it("methods that ask for exactly `first` accept 1000 and reject 1001", async () => {
    const fetch = fetchReturning(EMPTY);
    vi.stubGlobal("fetch", fetch);
    const q = query();
    await expect(q.getDailySnapshots({ projectId: "1", first: 1000 })).resolves.toEqual([]);
    await expect(q.getProjectAttesters("1", { first: 1000 })).resolves.toEqual([]);
    await expect(q.getWatcherAttesters("1", { first: 1000 })).resolves.toEqual([]);
    await expect(q.getDailySnapshots({ projectId: "1", first: 1001 })).rejects.toThrow(
      ConfigurationError,
    );
    await expect(q.getProjectAttesters("1", { first: 1001 })).rejects.toThrow(ConfigurationError);
    await expect(q.getWatcherAttesters("1", { first: 1001 })).rejects.toThrow(ConfigurationError);
  });

  it("getEnergyTypes asks for 256 rows (ids 0-255)", async () => {
    const fetch = fetchReturning({ energyTypes: [] });
    vi.stubGlobal("fetch", fetch);
    await query().getEnergyTypes();
    const sent = JSON.parse(fetch.mock.calls[0][1].body as string) as { query: string };
    expect(sent.query).toContain("energyTypes(first: 256,");
  });
});

describe("getEnergyTypes ordering", () => {
  it("sorts numerically, not as strings", async () => {
    const mk = (id: string) => ({ id, name: id, registered: true, totalGeneratedWh: "0" });
    vi.stubGlobal("fetch", fetchReturning({ energyTypes: ["1", "10", "11", "2", "9"].map(mk) }));
    const ids = (await query().getEnergyTypes()).map((t) => t.id);
    expect(ids).toEqual(["1", "2", "9", "10", "11"]);
  });
});

describe("TransactionError.txHash", () => {
  const HASH = "0x" + "ab".repeat(32);

  it("sendTx attaches the hash when the receipt wait fails after broadcast", async () => {
    const ctx = createMockContext();
    const call = vi.fn().mockResolvedValue({
      hash: HASH,
      wait: () => Promise.reject(new Error("timeout waiting for receipt")),
    });
    const err = await sendTx(call, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionError);
    expect((err as TransactionError).txHash).toBe(HASH);
  });

  it("sendTx leaves txHash undefined when nothing was broadcast", async () => {
    const ctx = createMockContext();
    const call = vi.fn().mockRejectedValue(new Error("connection refused"));
    const err = await sendTx(call, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionError);
    expect((err as TransactionError).txHash).toBeUndefined();
  });

  it("sendTx keeps the hash of an earlier attempt when a later attempt fails before sending", async () => {
    const ctx = createMockContext({
      tx: { minPriorityFeeGwei: 25, maxFeeMultiplier: 2, retryCount: 1, retryDelayMs: 0 },
    });
    const call = vi
      .fn()
      .mockResolvedValueOnce({ hash: "0x1", wait: () => Promise.reject(new Error("t1")) })
      .mockRejectedValueOnce(new Error("second attempt never sent"));
    const err = await sendTx(call, ctx).catch((e) => e);
    expect((err as TransactionError).txHash).toBe("0x1");
  });

  it("a revert on a later attempt carries the hash of the earlier broadcast attempt", async () => {
    const ctx = createMockContext({
      tx: { minPriorityFeeGwei: 25, maxFeeMultiplier: 2, retryCount: 1, retryDelayMs: 0 },
    });
    const call = vi
      .fn()
      .mockResolvedValueOnce({ hash: "0xA", wait: () => Promise.reject(new Error("timeout")) })
      .mockRejectedValueOnce({ data: encodeRegistryError("WatcherIsSuspended", [1n]) });
    const err = await sendTx(call, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(ContractRevertError);
    expect((err as ContractRevertError).errorName).toBe("WatcherIsSuspended");
    expect((err as ContractRevertError).txHash).toBe("0xA");
  });

  it("a revert from a call that never produced a hash has no txHash", async () => {
    const ctx = createMockContext();
    const call = vi
      .fn()
      .mockRejectedValue({ data: encodeRegistryError("WatcherIsSuspended", [1n]) });
    const err = await sendTx(call, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(ContractRevertError);
    expect((err as ContractRevertError).txHash).toBeUndefined();
  });

  it("sendTx reports the newest hash when several attempts were broadcast", async () => {
    const ctx = createMockContext({
      tx: { minPriorityFeeGwei: 25, maxFeeMultiplier: 2, retryCount: 1, retryDelayMs: 0 },
    });
    const call = vi
      .fn()
      .mockResolvedValueOnce({ hash: "0x1", wait: () => Promise.reject(new Error("t1")) })
      .mockResolvedValueOnce({ hash: "0x2", wait: () => Promise.reject(new Error("t2")) });
    const err = await sendTx(call, ctx).catch((e) => e);
    expect((err as TransactionError).txHash).toBe("0x2");
  });

  it("attest, attestBatch and revokeAttestation carry the hash of a sent transaction", async () => {
    const ctx = createMockContext();
    const failing = {
      hash: HASH,
      wait: vi.fn().mockRejectedValue(new Error("dropped")),
    };
    for (const method of ["attest", "multiAttest", "revoke"]) {
      getMock(ctx.eas, method).mockResolvedValue(failing);
    }
    const mod = new AttestationModule(ctx);
    const params = {
      projectId: 1,
      readings: [1n],
      readingIntervalMinutes: 60,
      fromTimestamp: 1700000000,
      method: "iot",
    };
    for (const run of [
      () => mod.attest(params),
      () => mod.attestBatch([params]),
      () => mod.revokeAttestation("0x" + "aa".repeat(32)),
    ]) {
      const err = await run().catch((e) => e);
      expect(err).toBeInstanceOf(TransactionError);
      expect((err as TransactionError).txHash).toBe(HASH);
    }
  });

  it("attest leaves txHash undefined when sending itself fails", async () => {
    const ctx = createMockContext();
    getMock(ctx.eas, "attest").mockRejectedValue(new Error("insufficient funds"));
    const err = await new AttestationModule(ctx)
      .attest({
        projectId: 1,
        readings: [1n],
        readingIntervalMinutes: 60,
        fromTimestamp: 1700000000,
        method: "iot",
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(TransactionError);
    expect((err as TransactionError).txHash).toBeUndefined();
  });
});
