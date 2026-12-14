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
import {
  EnergyQuery,
  isMissingFunctionRevert,
  isSubgraphMissingSuspensionFields,
} from "../src/EnergyQuery.js";
import frozenQueries from "./fixtures/default-queries-138ed03.json";
import {
  ConfigurationError,
  EnergySDKError,
  SubgraphSuspensionFieldsMissingError,
} from "../src/errors.js";
import { NOT_V1_ANSWERS, V1_ANSWERS, realEthersCallError } from "./helpers/rpcErrors.js";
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

  it.each(Object.entries(V1_ANSWERS))(
    "real ethers error for %s is read as a v1 registry (watcherSuspended undefined)",
    async (_name, answer) => {
      const err = await realEthersCallError(answer);
      expect(isMissingFunctionRevert(err)).toBe(true);
      stubSubgraph();
      const report = await q().checkProjectIntegrity(
        chain(async () => {
          throw err;
        }),
        "25",
      );
      expect(report.watcherSuspended).toBeUndefined();
      expect(report.ok).toBe(true);
    },
  );

  it.each(Object.entries(NOT_V1_ANSWERS))(
    "real ethers error for %s is NOT v1 and propagates",
    async (_name, answer) => {
      const err = await realEthersCallError(answer);
      expect(isMissingFunctionRevert(err)).toBe(false);
      stubSubgraph();
      await expect(
        q().checkProjectIntegrity(
          chain(async () => {
            throw err;
          }),
          "25",
        ),
      ).rejects.toBe(err);
    },
  );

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
    expect(result).toEqual({ ...watcher, suspensionsTruncated: false });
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

describe("suspension opt-in on watcher and project queries", () => {
  afterEach(() => vi.unstubAllGlobals());
  const q = () => new EnergyQuery({ network: Network.POLYGON });
  const mkFetch = (json: unknown) =>
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: vi.fn().mockResolvedValue(json),
    });
  const sent = (f: ReturnType<typeof vi.fn>) => JSON.parse(f.mock.calls[0][1].body);
  const oldSubgraph = { errors: [{ message: "Type `Watcher` has no field `suspended`" }] };

  it("default getWatchers/getWatcher/getProjects selections contain no suspension field", async () => {
    for (const run of [
      () => q().getWatchers(),
      () => q().getWatcher("1"),
      () => q().getProjects(),
      () => q().getProject("1"),
    ]) {
      const f = mkFetch({ data: { watchers: [], watcher: null, projects: [], project: null } });
      vi.stubGlobal("fetch", f);
      await run();
      expect(sent(f).query).not.toContain("suspended");
    }
  });

  it("getWatchers includeSuspension selects the fields", async () => {
    const f = mkFetch({ data: { watchers: [] } });
    vi.stubGlobal("fetch", f);
    await q().getWatchers({ includeSuspension: true });
    expect(sent(f).query).toContain("suspended suspendedReason suspendedAt");
    expect(sent(f).variables.where).toEqual({});
  });

  it("getWatchers suspended filter sets where and implies the fields", async () => {
    const f = mkFetch({ data: { watchers: [] } });
    vi.stubGlobal("fetch", f);
    await q().getWatchers({ suspended: false });
    expect(sent(f).variables.where).toEqual({ suspended: false });
    expect(sent(f).query).toContain("suspended suspendedReason suspendedAt");
  });

  it("iterateWatchers keeps the opt-in across pages", async () => {
    const f = mkFetch({ data: { watchers: [] } });
    vi.stubGlobal("fetch", f);
    for await (const _ of q().iterateWatchers({ suspended: true })) void _;
    expect(sent(f).variables.where).toEqual({ suspended: true });
  });

  it("getWatcher includeSuspension selects the fields", async () => {
    const f = mkFetch({ data: { watcher: null } });
    vi.stubGlobal("fetch", f);
    await q().getWatcher("1", { includeSuspension: true });
    expect(sent(f).query).toContain("suspended suspendedReason suspendedAt");
  });

  it("project queries opt in to watcher.suspended", async () => {
    const f1 = mkFetch({ data: { projects: [] } });
    vi.stubGlobal("fetch", f1);
    await q().getProjects({ includeWatcherSuspension: true });
    expect(sent(f1).query).toMatch(/watcher \{ id name suspended \}/);
    const f2 = mkFetch({ data: { project: null } });
    vi.stubGlobal("fetch", f2);
    await q().getProject("1", { includeWatcherSuspension: true });
    expect(sent(f2).query).toMatch(/watcher \{ id name suspended \}/);
  });

  it("opt-in calls map the old-subgraph error; default calls do not touch it", async () => {
    vi.stubGlobal("fetch", mkFetch(oldSubgraph));
    await expect(q().getWatchers({ includeSuspension: true })).rejects.toThrow(
      "predates registry v2 suspension fields",
    );
    await expect(q().getWatcher("1", { includeSuspension: true })).rejects.toThrow(
      "predates registry v2",
    );
    await expect(q().getProjects({ includeWatcherSuspension: true })).rejects.toThrow(
      "predates registry v2",
    );
    await expect(q().getProject("1", { includeWatcherSuspension: true })).rejects.toThrow(
      "predates registry v2",
    );
    // without the opt-in the raw error is left alone
    await expect(q().getWatchers()).rejects.toThrow("has no field");
  });

  it("getWatcherSuspension flags truncation beyond 100 episodes", async () => {
    const ep = (n: number) => ({
      id: `e${n}`,
      reason: "r",
      suspendedAt: String(n),
      suspendedAtBlock: "1",
      suspendedTxHash: "0x",
      unsuspendedAt: null,
      unsuspendedAtBlock: null,
      unsuspendedTxHash: null,
    });
    const base = {
      id: "1",
      suspended: false,
      suspendedReason: null,
      suspendedAt: null,
      pendingOwner: null,
    };
    const f = mkFetch({
      data: { watcher: { ...base, suspensions: Array.from({ length: 101 }, (_, i) => ep(i)) } },
    });
    vi.stubGlobal("fetch", f);
    const r = await q().getWatcherSuspension("1");
    expect(sent(f).query).toContain("first: 101");
    expect(r?.suspensions).toHaveLength(100);
    expect(r?.suspensions[99].id).toBe("e99");
    expect(r?.suspensionsTruncated).toBe(true);
    vi.stubGlobal(
      "fetch",
      mkFetch({
        data: { watcher: { ...base, suspensions: Array.from({ length: 100 }, (_, i) => ep(i)) } },
      }),
    );
    const r2 = await q().getWatcherSuspension("1");
    expect(r2?.suspensions).toHaveLength(100);
    expect(r2?.suspensionsTruncated).toBe(false);
  });
});

describe("default subgraph requests stay byte-identical to 138ed03", () => {
  afterEach(() => vi.unstubAllGlobals());
  const q = () => new EnergyQuery({ network: Network.POLYGON });
  const cases: [keyof typeof frozenQueries, (x: EnergyQuery) => Promise<unknown>][] = [
    ["getWatcher", (x) => x.getWatcher("1")],
    ["getWatchers", (x) => x.getWatchers()],
    ["getProject", (x) => x.getProject("1")],
    ["getProjects", (x) => x.getProjects()],
  ];
  it.each(cases)("%s", async (name, run) => {
    const f = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ data: { watcher: null, watchers: [], project: null, projects: [] } }),
    });
    vi.stubGlobal("fetch", f);
    await run(q());
    expect(JSON.parse(f.mock.calls[0][1].body).query).toBe(frozenQueries[name]);
  });

  it("default calls do not remap the old-subgraph error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ errors: [{ message: "Type `Watcher` has no field `suspended`" }] }),
      }),
    );
    for (const [, run] of cases) {
      const err = await run(q()).catch((e: unknown) => e);
      expect((err as Error).message).toContain("has no field");
      expect((err as Error).message).not.toContain("predates");
    }
  });

  it("opted-in calls attach the original error as cause", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ errors: [{ message: "Type `Watcher` has no field `suspended`" }] }),
      }),
    );
    const err = (await q()
      .getWatchers({ includeSuspension: true })
      .catch((e: unknown) => e)) as Error;
    expect(err.message).toBe(
      "this subgraph deployment predates registry v2 suspension fields (Watcher.suspended); use a deployment with registry v2 support",
    );
    expect(err).toBeInstanceOf(SubgraphSuspensionFieldsMissingError);
    expect(isSubgraphMissingSuspensionFields(err)).toBe(true);
    expect((err.cause as Error).message).toContain("has no field `suspended`");
  });

  it("iterateWatchers keeps the filters on page 2", async () => {
    const watcher = (id: string) => ({ id });
    const f = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ data: { watchers: [watcher("1"), watcher("2")] } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ data: { watchers: [watcher("3")] } }),
      });
    vi.stubGlobal("fetch", f);
    const ids: string[] = [];
    for await (const w of q().iterateWatchers({ first: 1, suspended: true })) ids.push(w.id);
    expect(ids).toEqual(["1", "3"]);
    expect(f.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const call of f.mock.calls) {
      const body = JSON.parse(call[1].body);
      expect(body.variables.where).toEqual({ suspended: true });
      expect(body.query).toContain("suspended suspendedReason suspendedAt");
    }
  });

  it("iterateProjects keeps includeWatcherSuspension on page 2", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ data: { projects: [{ id: "1" }, { id: "2" }] } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ data: { projects: [{ id: "3" }] } }),
      });
    vi.stubGlobal("fetch", f);
    const ids: string[] = [];
    for await (const p of q().iterateProjects({ first: 1, includeWatcherSuspension: true })) {
      ids.push(p.id);
    }
    expect(ids).toEqual(["1", "3"]);
    expect(f.mock.calls).toHaveLength(2);
    for (const call of f.mock.calls) {
      expect(JSON.parse(call[1].body).query).toContain("watcher { id name suspended }");
    }
  });
});

describe("isSubgraphMissingSuspensionFields", () => {
  it.each([
    "Subgraph query error (GetWatcher): Type `Watcher` has no field `suspended`",
    "Type `Watcher` has no field `suspendedReason`",
    "Type `Watcher` has no field `suspensions`",
    "Type `Watcher` has no field `pendingOwner`",
    "Type `Watcher` has no field `suspendedAt`",
    'Cannot query field "suspended" on type "Watcher"',
    'Cannot query field "suspensions" on type "Watcher".',
    'Field "suspended" is not defined by type "Watcher_filter"',
    "Unknown field `suspended` on input type Watcher_filter",
  ])("recognises %s", (m) => {
    expect(isSubgraphMissingSuspensionFields(new Error(m))).toBe(true);
  });

  it.each([
    "Type `Watcher` has no field `owner`",
    "Subgraph query error: indexing error",
    "rate limit exceeded",
    "Subgraph request failed: ECONNREFUSED",
    "indexing error in handler handleWatcherSuspended",
    "watcher is suspended",
    "Type `Watcher` has no field `owner`, Type `Project` failed: suspended",
    "Type `Watcher` has no field `owner`, indexer error on suspensions",
    "Field `owner` is not defined by type Watcher_filter, suspended",
  ])("does not recognise %s", (m) => {
    expect(isSubgraphMissingSuspensionFields(new Error(m))).toBe(false);
  });

  it("recognises the SDK's own mapped error class (and not a message that merely says predates)", () => {
    const mapped = new SubgraphSuspensionFieldsMissingError("predates", {
      cause: new Error("x"),
    });
    expect(isSubgraphMissingSuspensionFields(mapped)).toBe(true);
    expect(mapped.name).toBe("SubgraphSuspensionFieldsMissingError");
    expect(mapped).toBeInstanceOf(Error);
    expect(mapped).toBeInstanceOf(EnergySDKError);
    // cross-realm / serialised copies: same name, not an instance
    expect(
      isSubgraphMissingSuspensionFields(
        Object.assign(new Error("x"), { name: "SubgraphSuspensionFieldsMissingError" }),
      ),
    ).toBe(true);
    expect(isSubgraphMissingSuspensionFields(new Error("predates registry v2"))).toBe(false);
  });

  it("ignores non-errors", () => {
    expect(isSubgraphMissingSuspensionFields(undefined)).toBe(false);
    expect(isSubgraphMissingSuspensionFields("has no field suspended")).toBe(false);
  });
});

describe("getDailyEnergy dayAssignment and unresolved periods", () => {
  afterEach(() => vi.unstubAllGlobals());
  const FROM = String(Date.UTC(2024, 0, 2) / 1000);
  const TO = String(Date.UTC(2024, 0, 3) / 1000);
  const row = (id: string, readings: string[], energyWh: string) => ({
    id,
    fromTimestamp: FROM,
    toTimestamp: TO,
    energyWh,
    attester: "0x1",
    metadataURI: null,
    readings,
    replaced: false,
    replacedBy: null,
    replaces: null,
    blockTimestamp: "1",
    blockNumber: "1",
    txHash: "0x",
    project: { id: "25", name: "p" },
    energyType: { id: "1", name: "solar_pv" },
  });
  const stub = (rows: unknown[]) =>
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ data: { energyAttestations: rows } }),
      }),
    );
  const q = () => new EnergyQuery({ network: Network.POLYGON });

  it("passes dayAssignment through (default start, midpoint opt-in)", async () => {
    stub([row("a", ["7"], "7")]);
    const start = await q().getDailyEnergy("25", { timeZone: "America/Bogota" });
    expect(start.days.map((d) => d.date)).toEqual(["2024-01-01"]);
    const mid = await q().getDailyEnergy("25", {
      timeZone: "America/Bogota",
      dayAssignment: "midpoint",
    });
    expect(mid.days.map((d) => d.date)).toEqual(["2024-01-02"]);
  });

  it("validates dayAssignment and timeZone before downloading", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(
      q().getDailyEnergy("25", { dayAssignment: "end" as unknown as "start" }),
    ).rejects.toThrow(ConfigurationError);
    await expect(q().getDailyEnergy("25", { timeZone: "Nope/Zone" })).rejects.toThrow(
      ConfigurationError,
    );
    expect(f).not.toHaveBeenCalled();
  });

  it("unresolved empty_readings entries carry the period", async () => {
    stub([row("e", [], "500")]);
    const r = await q().getDailyEnergy("25");
    expect(r.unresolved).toEqual([
      { id: "e", energyWh: "500", reason: "empty_readings", fromTimestamp: FROM, toTimestamp: TO },
    ]);
  });
});
