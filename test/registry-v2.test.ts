/**
 * Registry v2 support: ABI surface, event decoding, typed errors, write helpers, read helpers and
 * suspension-aware integrity checks. The fit-check table in the README maps each core feature to
 * the test that covers it here.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Interface, ZeroAddress, ZeroHash } from "ethers";
import { ENERGY_REGISTRY_ABI } from "../src/abi/EnergyRegistry.js";
import { decodeRegistryEvent } from "../src/registryEvents.js";
import {
  ContractErrorCode,
  ContractRevertError,
  decodeContractError,
  describeContractError,
} from "../src/errors.js";
import { WatcherModule } from "../src/modules/WatcherModule.js";
import { EnergyTypeModule } from "../src/modules/EnergyTypeModule.js";
import { ReadModule } from "../src/modules/ReadModule.js";
import { EnergyQuery } from "../src/EnergyQuery.js";
import { evaluateProjectIntegrity, integrityAlerts } from "../src/analytics.js";
import { Network } from "../src/types.js";
import {
  createMockContext,
  createMockLog,
  createMockReceipt,
  createMockTx,
  encodeRegistryError,
  getMock,
  registryInterface,
  resolverInterface,
} from "./helpers/mocks.js";

const ADDR1 = "0x0000000000000000000000000000000000000001";
const ADDR2 = "0x0000000000000000000000000000000000000002";
const UID = "0x" + "cd".repeat(32);

const names = (type: string) =>
  new Set(
    (ENERGY_REGISTRY_ABI as readonly { type: string; name?: string }[])
      .filter((x) => x.type === type)
      .map((x) => x.name),
  );

describe("registry v2 ABI surface", () => {
  it("has every function added by v2", () => {
    const fns = names("function");
    for (const n of [
      "acceptWatcherOwnership",
      "acceptEnergyTypeAdmin",
      "getPendingWatcherOwner",
      "getPendingEnergyTypeAdmin",
      "suspendWatcher",
      "unsuspendWatcher",
      "isWatcherSuspended",
      "getAttestationRecord",
      "hasAttestationRecord",
      "getProjectContext",
      // kept from v1 (the two-step functions reuse the v1 names)
      "transferWatcherOwnership",
      "transferEnergyTypeAdmin",
      "recordAttestation",
      "recordReplacement",
    ]) {
      expect(fns.has(n), n).toBe(true);
    }
  });

  it("has the four new events and no EnergyRevoked", () => {
    const events = names("event");
    for (const n of [
      "WatcherSuspended",
      "WatcherUnsuspended",
      "WatcherOwnershipTransferStarted",
      "EnergyTypeAdminTransferStarted",
      "WatcherOwnershipTransferred",
      "EnergyTypeAdminTransferred",
    ]) {
      expect(events.has(n), n).toBe(true);
    }
    expect(events.has("EnergyRevoked")).toBe(false);
  });

  it("has every new custom error, and each has a ContractErrorCode constant", () => {
    const errors = names("error");
    const added = [
      "EnergyTypeAlreadyRegistered",
      "EnergyValueTooLarge",
      "ZeroAddress",
      "UnauthorizedPendingWatcherOwner",
      "UnauthorizedPendingEnergyTypeAdmin",
      "WatcherIsSuspended",
      "WatcherNotSuspended",
      "InvalidPeriod",
      "ZeroAttestationUid",
      "AttestationRecordExists",
      "ReplacementUidEqualsOld",
    ];
    for (const n of added) {
      expect(errors.has(n), n).toBe(true);
      expect(ContractErrorCode[n as keyof typeof ContractErrorCode], n).toBe(n);
    }
  });

  it("every registry custom error in the ABI has a ContractErrorCode constant", () => {
    const codes = new Set(Object.values(ContractErrorCode));
    const missing = [...names("error")].filter((n) => !codes.has(n as never));
    // OpenZeppelin library errors the SDK does not name individually
    expect(missing.sort()).toEqual([
      "AddressEmptyCode",
      "ERC1967NonPayable",
      "FailedCall",
      "NotInitializing",
      "UUPSUnsupportedProxiableUUID",
    ]);
  });
});

describe("decodeRegistryEvent", () => {
  it("decodes WatcherSuspended", () => {
    const log = createMockLog(registryInterface, "WatcherSuspended", [7n, "audit"]);
    expect(decodeRegistryEvent(log)).toEqual({
      name: "WatcherSuspended",
      args: { watcherId: 7n, reason: "audit" },
    });
  });

  it("decodes WatcherUnsuspended", () => {
    const log = createMockLog(registryInterface, "WatcherUnsuspended", [7n]);
    expect(decodeRegistryEvent(log)).toEqual({
      name: "WatcherUnsuspended",
      args: { watcherId: 7n },
    });
  });

  it("decodes WatcherOwnershipTransferStarted", () => {
    const log = createMockLog(registryInterface, "WatcherOwnershipTransferStarted", [
      3n,
      ADDR1,
      ADDR2,
    ]);
    expect(decodeRegistryEvent(log)).toEqual({
      name: "WatcherOwnershipTransferStarted",
      args: { watcherId: 3n, currentOwner: ADDR1, pendingOwner: ADDR2 },
    });
  });

  it("decodes EnergyTypeAdminTransferStarted", () => {
    const log = createMockLog(registryInterface, "EnergyTypeAdminTransferStarted", [ADDR1, ADDR2]);
    expect(decodeRegistryEvent(log)).toEqual({
      name: "EnergyTypeAdminTransferStarted",
      args: { currentAdmin: ADDR1, pendingAdmin: ADDR2 },
    });
  });

  it("decodes the accept-time events (they now fire on accept)", () => {
    const owner = decodeRegistryEvent(
      createMockLog(registryInterface, "WatcherOwnershipTransferred", [3n, ADDR1, ADDR2]),
    );
    expect(owner?.name).toBe("WatcherOwnershipTransferred");
    const admin = decodeRegistryEvent(
      createMockLog(registryInterface, "EnergyTypeAdminTransferred", [ADDR1, ADDR2]),
    );
    expect(admin?.name).toBe("EnergyTypeAdminTransferred");
  });

  it("returns null for logs that are not registry events", () => {
    expect(decodeRegistryEvent({ topics: ["0x" + "11".repeat(32)], data: "0x" })).toBeNull();
    expect(decodeRegistryEvent({ topics: [], data: "0x" })).toBeNull();
    const garbled = createMockLog(registryInterface, "WatcherSuspended", [1n, "x"]);
    expect(decodeRegistryEvent({ topics: garbled.topics, data: "0x12" })).toBeNull();
  });
});

describe("typed errors for the v2 custom errors", () => {
  const cases: [string, unknown[], RegExp][] = [
    ["EnergyTypeAlreadyRegistered", [5], /Energy type 5 is already registered/],
    ["EnergyValueTooLarge", [2n ** 200n], /does not fit in uint192/],
    ["ZeroAddress", [], /zero address is not allowed/],
    ["UnauthorizedPendingWatcherOwner", [ADDR1, 9], /not the pending owner of watcher 9/],
    ["UnauthorizedPendingEnergyTypeAdmin", [ADDR1], /not the pending energy type admin/],
    ["WatcherIsSuspended", [4], /Watcher 4 is suspended/],
    ["WatcherNotSuspended", [4], /Watcher 4 is not suspended/],
    ["InvalidPeriod", [10, 5], /toTimestamp \(5\) must be greater than fromTimestamp \(10\)/],
    ["ZeroAttestationUid", [], /zero attestation UID/],
    ["AttestationRecordExists", [UID], /already has a registry record/],
    ["ReplacementUidEqualsOld", [UID], /cannot reuse the UID it replaces/],
  ];

  it.each(cases)("%s decodes with a clear description", (name, args, re) => {
    const data = encodeRegistryError(name, args);
    const err = decodeContractError({ data }, registryInterface, resolverInterface);
    expect(err).toBeInstanceOf(ContractRevertError);
    const e = err as ContractRevertError;
    expect(e.errorName).toBe(name);
    expect(e.source).toBe("registry");
    expect(e.message).toBe(`Contract reverted: ${name} (source: registry)`);
    expect(e.description).toMatch(re);
  });

  it("stringifies bigint arguments", () => {
    const data = encodeRegistryError("WatcherIsSuspended", [12n]);
    const e = decodeContractError({ data }, registryInterface, resolverInterface);
    expect((e as ContractRevertError).errorArgs).toEqual({ watcherId: "12" });
  });

  it("has no description for errors the SDK does not explain", () => {
    expect(describeContractError("ProjectNotRegistered", { projectId: "1" })).toBeUndefined();
    const data = encodeRegistryError("ProjectNotRegistered", [1]);
    const e = decodeContractError({ data }, registryInterface, resolverInterface);
    expect((e as ContractRevertError).description).toBeUndefined();
  });
});

describe("WatcherModule v2 write helpers", () => {
  function ctxWith(method: string, hash = "0xhash") {
    const ctx = createMockContext();
    getMock(ctx.registry, method).mockResolvedValue(createMockTx(createMockReceipt([], hash)));
    return ctx;
  }

  it("acceptWatcherOwnership calls the registry and returns the tx hash", async () => {
    const ctx = ctxWith("acceptWatcherOwnership", "0xaccept");
    const result = await new WatcherModule(ctx).acceptWatcherOwnership(5n);
    expect(result).toEqual({ txHash: "0xaccept" });
    expect(getMock(ctx.registry, "acceptWatcherOwnership")).toHaveBeenCalledWith(
      5n,
      expect.anything(),
    );
  });

  it("acceptWatcherOwnership surfaces UnauthorizedPendingWatcherOwner", async () => {
    const ctx = createMockContext();
    const data = encodeRegistryError("UnauthorizedPendingWatcherOwner", [ADDR1, 5]);
    getMock(ctx.registry, "acceptWatcherOwnership").mockRejectedValue({ data });
    const err = await new WatcherModule(ctx).acceptWatcherOwnership(5).catch((e) => e);
    expect(err).toBeInstanceOf(ContractRevertError);
    expect(err.errorName).toBe("UnauthorizedPendingWatcherOwner");
  });

  it("transferWatcherOwnership still takes (watcherId, newOwner) and surfaces ZeroAddress", async () => {
    const ctx = createMockContext();
    const data = encodeRegistryError("ZeroAddress", []);
    getMock(ctx.registry, "transferWatcherOwnership").mockRejectedValue({ data });
    const err = await new WatcherModule(ctx)
      .transferWatcherOwnership(5, ZeroAddress)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ContractRevertError);
    expect(err.errorName).toBe("ZeroAddress");
  });

  it("suspendWatcher passes (watcherId, reason)", async () => {
    const ctx = ctxWith("suspendWatcher", "0xsusp");
    const result = await new WatcherModule(ctx).suspendWatcher(3, "compliance hold");
    expect(result).toEqual({ txHash: "0xsusp" });
    expect(getMock(ctx.registry, "suspendWatcher")).toHaveBeenCalledWith(
      3,
      "compliance hold",
      expect.anything(),
    );
  });

  it("suspendWatcher surfaces WatcherIsSuspended and the owner-only revert", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "suspendWatcher").mockRejectedValueOnce({
      data: encodeRegistryError("WatcherIsSuspended", [3]),
    });
    const mod = new WatcherModule(ctx);
    const e1 = await mod.suspendWatcher(3, "x").catch((e) => e);
    expect(e1.errorName).toBe("WatcherIsSuspended");

    getMock(ctx.registry, "suspendWatcher").mockRejectedValueOnce({
      data: encodeRegistryError("OwnableUnauthorizedAccount", [ADDR1]),
    });
    const e2 = await mod.suspendWatcher(3, "x").catch((e) => e);
    expect(e2.errorName).toBe("OwnableUnauthorizedAccount");
  });

  it("unsuspendWatcher calls the registry and surfaces WatcherNotSuspended", async () => {
    const ctx = ctxWith("unsuspendWatcher", "0xunsusp");
    const mod = new WatcherModule(ctx);
    expect(await mod.unsuspendWatcher(3n)).toEqual({ txHash: "0xunsusp" });
    expect(getMock(ctx.registry, "unsuspendWatcher")).toHaveBeenCalledWith(3n, expect.anything());

    getMock(ctx.registry, "unsuspendWatcher").mockRejectedValue({
      data: encodeRegistryError("WatcherNotSuspended", [3]),
    });
    const err = await mod.unsuspendWatcher(3n).catch((e) => e);
    expect(err.errorName).toBe("WatcherNotSuspended");
  });

  it("estimate helpers forward args and decode reverts", async () => {
    const ctx = createMockContext();
    const mod = new WatcherModule(ctx);
    getMock(ctx.registry, "acceptWatcherOwnership").estimateGas.mockResolvedValue(51_000n);
    getMock(ctx.registry, "suspendWatcher").estimateGas.mockResolvedValue(52_000n);
    getMock(ctx.registry, "unsuspendWatcher").estimateGas.mockResolvedValue(30_000n);
    expect(await mod.estimateAcceptWatcherOwnershipGas(5)).toBe(51_000n);
    expect(await mod.estimateSuspendWatcherGas(5, "r")).toBe(52_000n);
    expect(await mod.estimateUnsuspendWatcherGas(5)).toBe(30_000n);
    expect(getMock(ctx.registry, "suspendWatcher").estimateGas).toHaveBeenCalledWith(5, "r");
    expect(getMock(ctx.registry, "acceptWatcherOwnership").estimateGas).toHaveBeenCalledWith(5);
    expect(getMock(ctx.registry, "unsuspendWatcher").estimateGas).toHaveBeenCalledWith(5);

    getMock(ctx.registry, "unsuspendWatcher").estimateGas.mockRejectedValue({
      data: encodeRegistryError("WatcherNotSuspended", [5]),
    });
    const err = await mod.estimateUnsuspendWatcherGas(5).catch((e) => e);
    expect(err.errorName).toBe("WatcherNotSuspended");
  });
});

describe("EnergyTypeModule v2 write helpers", () => {
  it("acceptEnergyTypeAdmin calls the registry and returns the tx hash", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "acceptEnergyTypeAdmin").mockResolvedValue(
      createMockTx(createMockReceipt([], "0xadmin")),
    );
    const result = await new EnergyTypeModule(ctx).acceptEnergyTypeAdmin();
    expect(result).toEqual({ txHash: "0xadmin" });
    expect(getMock(ctx.registry, "acceptEnergyTypeAdmin")).toHaveBeenCalledWith(expect.anything());
  });

  it("acceptEnergyTypeAdmin surfaces UnauthorizedPendingEnergyTypeAdmin", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "acceptEnergyTypeAdmin").mockRejectedValue({
      data: encodeRegistryError("UnauthorizedPendingEnergyTypeAdmin", [ADDR1]),
    });
    const err = await new EnergyTypeModule(ctx).acceptEnergyTypeAdmin().catch((e) => e);
    expect(err.errorName).toBe("UnauthorizedPendingEnergyTypeAdmin");
  });

  it("estimateAcceptEnergyTypeAdminGas forwards and decodes", async () => {
    const ctx = createMockContext();
    const mod = new EnergyTypeModule(ctx);
    getMock(ctx.registry, "acceptEnergyTypeAdmin").estimateGas.mockResolvedValue(40_000n);
    expect(await mod.estimateAcceptEnergyTypeAdminGas()).toBe(40_000n);
    getMock(ctx.registry, "acceptEnergyTypeAdmin").estimateGas.mockRejectedValue({
      data: encodeRegistryError("UnauthorizedPendingEnergyTypeAdmin", [ADDR2]),
    });
    const err = await mod.estimateAcceptEnergyTypeAdminGas().catch((e) => e);
    expect(err.errorName).toBe("UnauthorizedPendingEnergyTypeAdmin");
  });

  it("registerEnergyType surfaces EnergyTypeAlreadyRegistered", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "registerEnergyType").mockRejectedValue({
      data: encodeRegistryError("EnergyTypeAlreadyRegistered", [5]),
    });
    const err = await new EnergyTypeModule(ctx).registerEnergyType(5, "x").catch((e) => e);
    expect(err.errorName).toBe("EnergyTypeAlreadyRegistered");
  });

  it("transferEnergyTypeAdmin surfaces ZeroAddress", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "transferEnergyTypeAdmin").mockRejectedValue({
      data: encodeRegistryError("ZeroAddress", []),
    });
    const err = await new EnergyTypeModule(ctx)
      .transferEnergyTypeAdmin(ZeroAddress)
      .catch((e) => e);
    expect(err.errorName).toBe("ZeroAddress");
  });
});

describe("ReadModule v2 views", () => {
  it("isWatcherSuspended reads the flag, optionally at a block", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "isWatcherSuspended").mockResolvedValue(true);
    const mod = new ReadModule(ctx);
    expect(await mod.isWatcherSuspended(3)).toBe(true);
    expect(getMock(ctx.registry, "isWatcherSuspended")).toHaveBeenLastCalledWith(3);
    await mod.isWatcherSuspended(3n, 100);
    expect(getMock(ctx.registry, "isWatcherSuspended")).toHaveBeenLastCalledWith(3n, {
      blockTag: 100,
    });
  });

  it("getPendingWatcherOwner / getPendingEnergyTypeAdmin return the proposed address", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getPendingWatcherOwner").mockResolvedValue(ADDR2);
    getMock(ctx.registry, "getPendingEnergyTypeAdmin").mockResolvedValue(ZeroAddress);
    const mod = new ReadModule(ctx);
    expect(await mod.getPendingWatcherOwner(3)).toBe(ADDR2);
    expect(getMock(ctx.registry, "getPendingWatcherOwner")).toHaveBeenCalledWith(3);
    expect(await mod.getPendingEnergyTypeAdmin()).toBe(ZeroAddress);
  });

  it("getAttestationRecord returns bigint fields and exists=true for a v2 record", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getAttestationRecord").mockResolvedValue({
      toTimestamp: 1_704_258_000n,
      energyWh: 1234n,
    });
    expect(await new ReadModule(ctx).getAttestationRecord(UID)).toEqual({
      toTimestamp: 1_704_258_000n,
      energyWh: 1234n,
      exists: true,
    });
    expect(getMock(ctx.registry, "getAttestationRecord")).toHaveBeenCalledWith(UID);
  });

  it("getAttestationRecord returns exists=false for unknown or pre-v2 UIDs", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getAttestationRecord").mockResolvedValue({
      toTimestamp: 0n,
      energyWh: 0n,
    });
    expect(await new ReadModule(ctx).getAttestationRecord(ZeroHash)).toEqual({
      toTimestamp: 0n,
      energyWh: 0n,
      exists: false,
    });
  });

  it("getAttestationRecord reports exists=true for a zero-energy period", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getAttestationRecord").mockResolvedValue({
      toTimestamp: 1_704_258_000n,
      energyWh: 0n,
    });
    expect(await new ReadModule(ctx).getAttestationRecord(UID)).toEqual({
      toTimestamp: 1_704_258_000n,
      energyWh: 0n,
      exists: true,
    });
  });

  it("hasAttestationRecord forwards the uid", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "hasAttestationRecord").mockResolvedValue(false);
    expect(await new ReadModule(ctx).hasAttestationRecord(UID)).toBe(false);
    expect(getMock(ctx.registry, "hasAttestationRecord")).toHaveBeenCalledWith(UID);
  });

  it("getProjectContext returns a typed tuple", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getProjectContext").mockResolvedValue({
      registered: true,
      watcherId: 4,
      energyType: 1n,
    });
    expect(await new ReadModule(ctx).getProjectContext(9)).toEqual({
      registered: true,
      watcherId: 4n,
      energyType: 1,
    });
  });
});

describe("integrity check and suspension", () => {
  afterEach(() => vi.unstubAllGlobals());

  const FROM = "1704085200";
  const TO = String(1704085200 + 2 * 86400);
  const respond = (body: unknown) => ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: vi.fn().mockResolvedValue(body),
  });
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
    watcher: { id: "3", name: "w" },
    energyType: { id: "1", name: "solar_pv" },
  };
  const att = {
    id: "a",
    fromTimestamp: FROM,
    toTimestamp: TO,
    energyWh: "16",
    attester: "0x1",
    metadataURI: null,
    readings: ["7", "9"],
    replaced: false,
    replacedBy: null,
    replaces: null,
    blockTimestamp: "1",
    blockNumber: "1",
    txHash: "0x",
    project: { id: "25", name: "p" },
    energyType: { id: "1", name: "solar_pv" },
  };

  function stubSubgraph() {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body);
        let data: unknown;
        if (body.query.includes("_meta")) {
          data = { _meta: { block: { number: 1234 }, hasIndexingErrors: false } };
        } else if (body.query.includes("GetProject(")) {
          data = { project: projectRow };
        } else {
          data = { energyAttestations: [att] };
        }
        return Promise.resolve(respond({ data }));
      }),
    );
  }

  const chain = (suspended?: () => Promise<boolean>) => ({
    getTotalGeneratedEnergy: vi.fn().mockResolvedValue(16n),
    getTotalConsumedEnergy: vi.fn().mockResolvedValue(0n),
    getProjectLastTimestamp: vi.fn().mockResolvedValue(BigInt(TO)),
    ...(suspended ? { isWatcherSuspended: vi.fn().mockImplementation(suspended) } : {}),
  });
  const q = () => new EnergyQuery({ network: Network.POLYGON });

  it("flags a suspended watcher without failing ok or alerting", async () => {
    stubSubgraph();
    const c = chain(async () => true);
    const report = await q().checkProjectIntegrity(c, "25");
    expect(report.watcherSuspended).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.issues.map((i) => i.code)).toEqual(["WATCHER_SUSPENDED"]);
    expect(report.issues[0].message).toContain("watcher 3 is suspended");
    expect(integrityAlerts(report)).toEqual([]);
    expect(c.isWatcherSuspended).toHaveBeenCalledWith(3n, 1234);
  });

  it("reports watcherSuspended=false for an active watcher", async () => {
    stubSubgraph();
    const report = await q().checkProjectIntegrity(
      chain(async () => false),
      "25",
    );
    expect(report.watcherSuspended).toBe(false);
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("still reports value mismatches while suspended (suspension does not excuse them)", async () => {
    stubSubgraph();
    const c = chain(async () => true);
    c.getTotalGeneratedEnergy.mockResolvedValue(20n);
    const report = await q().checkProjectIntegrity(c, "25");
    expect(report.ok).toBe(false);
    const codes = integrityAlerts(report).map((i) => i.code);
    expect(codes).toContain("SUBGRAPH_TOTAL_MISMATCH");
    expect(codes).not.toContain("WATCHER_SUSPENDED");
  });

  it("leaves watcherSuspended undefined for a reader without isWatcherSuspended", async () => {
    stubSubgraph();
    const report = await q().checkProjectIntegrity(chain(), "25");
    expect(report.watcherSuspended).toBeUndefined();
    expect(report.ok).toBe(true);
  });

  const callException = (message: string, extra: Record<string, unknown> = {}) =>
    Object.assign(new Error(message), { code: "CALL_EXCEPTION", data: null, ...extra });

  it("treats a genuine empty revert (v1 registry) as unknown, not as an error", async () => {
    stubSubgraph();
    const report = await q().checkProjectIntegrity(
      chain(async () => {
        throw callException("execution reverted (no data present; likely require(false))", {
          shortMessage: "execution reverted (no data present; likely require(false))",
          reason: null,
          info: { error: { message: "execution reverted" } },
        });
      }),
      "25",
    );
    expect(report.watcherSuspended).toBeUndefined();
    expect(report.ok).toBe(true);
  });

  it.each([
    ["missing trie node", { info: { error: { message: "missing trie node abc (path )" } } }],
    [
      "missing trie node wrapped with a revert-like short message",
      {
        shortMessage: "execution reverted (no data present)",
        info: { error: { message: "missing trie node abc (path )" } },
      },
    ],
    ["header not found", { info: { error: { message: "header not found" } } }],
    [
      "rate limit",
      {
        shortMessage: "could not coalesce error",
        info: { error: { message: "rate limit exceeded" } },
      },
    ],
  ])("does not report %s as v1 (ethers CALL_EXCEPTION with null data)", async (_n, extra) => {
    stubSubgraph();
    const err = callException("missing revert data", extra);
    let calls = 0;
    // pin errors are retried by the pinning logic; every other one must propagate
    const c = chain(async () => {
      calls++;
      throw err;
    });
    const result = await q()
      .checkProjectIntegrity(c, "25")
      .then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
    if ("r" in result) {
      // pin-unavailable errors end in an un-pinned retry that also fails: must not happen silently
      expect(result.r.watcherSuspended).toBeUndefined();
      throw new Error("expected the error to propagate");
    }
    expect(result.e).toBe(err);
    expect(calls).toBeGreaterThan(0);
  });

  it("propagates a rate-limit error from the suspension read", async () => {
    stubSubgraph();
    await expect(
      q().checkProjectIntegrity(
        chain(async () => {
          throw Object.assign(new Error("429 too many requests"), { code: "SERVER_ERROR" });
        }),
        "25",
      ),
    ).rejects.toThrow("429");
  });

  it("does not swallow a CALL_EXCEPTION that carries revert data", async () => {
    stubSubgraph();
    await expect(
      q().checkProjectIntegrity(
        chain(async () => {
          throw Object.assign(new Error("reverted"), { code: "CALL_EXCEPTION", data: "0x1234" });
        }),
        "25",
      ),
    ).rejects.toThrow("reverted");
  });

  it("evaluateProjectIntegrity is pure: suspended input yields the informational issue", () => {
    const report = evaluateProjectIntegrity({
      project: {
        id: "25",
        totalGeneratedWh: "16",
        totalConsumedWh: "0",
        lastToTimestamp: TO,
        energyType: { id: "1" },
      },
      activeAttestations: [att],
      onChain: { totalGenerated: 16n, totalConsumed: 0n, lastTimestamp: BigInt(TO) },
      watcherSuspended: true,
    });
    expect(report.ok).toBe(true);
    expect(report.watcherSuspended).toBe(true);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0].code).toBe("WATCHER_SUSPENDED");
  });
});

describe("two-step ownership: ABI-level sanity", () => {
  it("the v2 ABI interface encodes the accept calls", () => {
    const iface = new Interface(ENERGY_REGISTRY_ABI);
    expect(iface.getFunction("acceptWatcherOwnership")?.inputs).toHaveLength(1);
    expect(iface.getFunction("acceptEnergyTypeAdmin")?.inputs).toHaveLength(0);
  });
});

describe("EnergyQuery.getWatcherSuspension", () => {
  afterEach(() => vi.unstubAllGlobals());

  const mkFetch = (data: unknown) =>
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: vi.fn().mockResolvedValue({ data }),
    });

  it("queries the suspension fields with the watcher id as variable", async () => {
    const watcher = {
      id: "3",
      suspended: true,
      suspendedReason: "audit",
      suspendedAt: "1700000000",
      pendingOwner: null,
      suspensions: [],
    };
    const fetchMock = mkFetch({ watcher });
    vi.stubGlobal("fetch", fetchMock);
    const result = await new EnergyQuery({ network: Network.POLYGON }).getWatcherSuspension("3");
    expect(result).toEqual(watcher);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.variables).toEqual({ id: "3" });
    expect(body.query).toContain("suspended");
    expect(body.query).toMatch(/suspensions\(orderBy: suspendedAt, orderDirection: asc/);
  });

  it("returns null for an unknown watcher", async () => {
    vi.stubGlobal("fetch", mkFetch({ watcher: null }));
    expect(
      await new EnergyQuery({ network: Network.POLYGON }).getWatcherSuspension("999"),
    ).toBeNull();
  });

  it("maps a missing-field GraphQL error to a clear message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: vi.fn().mockResolvedValue({
          errors: [{ message: "Type `Watcher` has no field `suspended`" }],
        }),
      }),
    );
    await expect(
      new EnergyQuery({ network: Network.POLYGON }).getWatcherSuspension("3"),
    ).rejects.toThrow("predates registry v2 suspension fields");
  });

  it("rethrows other query errors unchanged", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: vi.fn().mockResolvedValue({ errors: [{ message: "indexing error" }] }),
      }),
    );
    await expect(
      new EnergyQuery({ network: Network.POLYGON }).getWatcherSuspension("3"),
    ).rejects.toThrow("indexing error");
  });
});
