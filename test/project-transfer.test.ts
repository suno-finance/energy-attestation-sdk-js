/**
 * Registry v2 two-step project transfer: ABI surface, events, errors, the on-chain pending view
 * and the subgraph pending-transfer query. Module write/estimate tests live in
 * test/modules/project.test.ts.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Interface, ZeroAddress, getAddress } from "ethers";
import { ENERGY_REGISTRY_ABI } from "../src/abi/EnergyRegistry.js";
import { decodeRegistryEvent } from "../src/registryEvents.js";
import { ContractErrorCode, ContractRevertError, describeContractError } from "../src/errors.js";
import { ProjectModule } from "../src/modules/ProjectModule.js";
import { ReadModule } from "../src/modules/ReadModule.js";
import { EnergyQuery, isSubgraphMissingSuspensionFields } from "../src/EnergyQuery.js";
import { SubgraphSuspensionFieldsMissingError } from "../src/errors.js";
import { Network } from "../src/types.js";
import { createMockContext, createMockLog, getMock, registryInterface } from "./helpers/mocks.js";

const ADDR1 = "0x00000000000000000000000000000000000000a1";
const ADDR2 = "0x00000000000000000000000000000000000000b2";

const iface = new Interface(ENERGY_REGISTRY_ABI);

describe("project transfer ABI surface", () => {
  it("has the three writes and the view with the core signatures, and no transferProject", () => {
    expect(iface.getFunction("proposeProjectTransfer")?.format()).toBe(
      "proposeProjectTransfer(uint64,uint64)",
    );
    expect(iface.getFunction("cancelProjectTransfer")?.format()).toBe(
      "cancelProjectTransfer(uint64)",
    );
    // Core docs/ABI.md (registry-v2.0.0): acceptProjectTransfer(uint64,uint64) = 0xcbdbcbf5
    expect(iface.getFunction("acceptProjectTransfer")?.format()).toBe(
      "acceptProjectTransfer(uint64,uint64)",
    );
    expect(iface.getFunction("acceptProjectTransfer")?.selector).toBe("0xcbdbcbf5");
    expect(iface.getFunction("getPendingProjectTransfer")?.outputs.map((o) => o.name)).toEqual([
      "toWatcherId",
      "fromWatcherId",
      "proposer",
    ]);
    expect(iface.getFunction("transferProject")).toBeNull();
  });

  it("has the new errors with a ContractErrorCode constant each", () => {
    for (const n of [
      "NoPendingProjectTransfer",
      "StaleProjectTransfer",
      "ProposalTargetMismatch",
    ]) {
      expect(iface.getError(n), n).not.toBeNull();
      expect(ContractErrorCode[n as keyof typeof ContractErrorCode]).toBe(n);
    }
  });
});

describe("ProposalTargetMismatch", () => {
  it("matches the core error (selector 0x430154f1) and decodes with its arguments", async () => {
    expect(iface.getError("ProposalTargetMismatch")?.format()).toBe(
      "ProposalTargetMismatch(uint64,uint64,uint64)",
    );
    expect(iface.getError("ProposalTargetMismatch")?.selector).toBe("0x430154f1");

    const ctx = createMockContext();
    getMock(ctx.registry, "acceptProjectTransfer").mockRejectedValue({
      data: registryInterface.encodeErrorResult("ProposalTargetMismatch", [7, 3, 4]),
    });
    const err = await new ProjectModule(ctx).acceptProjectTransfer(7, 3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ContractRevertError);
    expect((err as ContractRevertError).errorName).toBe("ProposalTargetMismatch");
    expect((err as ContractRevertError).errorArgs).toEqual({
      projectId: "7",
      expectedToWatcherId: "3",
      pendingToWatcherId: "4",
    });
    expect((err as ContractRevertError).description).toContain("targets watcher 4, not 3");
  });
});

describe("project transfer events", () => {
  it("decodes ProjectTransferProposed", () => {
    const log = createMockLog(registryInterface, "ProjectTransferProposed", [7n, 1n, 2n, ADDR1]);
    const ev = decodeRegistryEvent(log);
    expect(ev?.name).toBe("ProjectTransferProposed");
    expect(ev?.args).toEqual({
      projectId: 7n,
      fromWatcherId: 1n,
      toWatcherId: 2n,
      proposer: getAddress(ADDR1),
    });
  });

  it("decodes ProjectTransferCancelled and ProjectTransferred", () => {
    const cancelled = decodeRegistryEvent(
      createMockLog(registryInterface, "ProjectTransferCancelled", [7n, 1n, 2n]),
    );
    expect(cancelled).toEqual({
      name: "ProjectTransferCancelled",
      args: { projectId: 7n, fromWatcherId: 1n, toWatcherId: 2n },
    });
    const accepted = decodeRegistryEvent(
      createMockLog(registryInterface, "ProjectTransferred", [7n, 1n, 2n]),
    );
    expect(accepted?.name).toBe("ProjectTransferred");
  });
});

describe("project transfer error descriptions", () => {
  it("explains NoPendingProjectTransfer and StaleProjectTransfer", () => {
    expect(describeContractError("NoPendingProjectTransfer", { projectId: "7" })).toContain(
      "proposeProjectTransfer",
    );
    expect(describeContractError("StaleProjectTransfer", { projectId: "7" })).toContain("stale");
  });
});

describe("sdk.read.getPendingProjectTransfer", () => {
  it("normalises the tuple to bigints and the proposer", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getPendingProjectTransfer").mockResolvedValue({
      toWatcherId: 2n,
      fromWatcherId: 1n,
      proposer: ADDR1,
    });
    expect(await new ReadModule(ctx).getPendingProjectTransfer(7)).toEqual({
      toWatcherId: 2n,
      fromWatcherId: 1n,
      proposer: ADDR1,
    });
    expect(getMock(ctx.registry, "getPendingProjectTransfer")).toHaveBeenCalledWith(7);
  });

  it("returns zeros when nothing is pending", async () => {
    const ctx = createMockContext();
    getMock(ctx.registry, "getPendingProjectTransfer").mockResolvedValue({
      toWatcherId: 0n,
      fromWatcherId: 0n,
      proposer: ZeroAddress,
    });
    expect(await new ReadModule(ctx).getPendingProjectTransfer(7)).toEqual({
      toWatcherId: 0n,
      fromWatcherId: 0n,
      proposer: ZeroAddress,
    });
  });
});

describe("EnergyQuery.getPendingProjectTransfer", () => {
  afterEach(() => vi.unstubAllGlobals());

  const respond = (body: unknown) =>
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: vi.fn().mockResolvedValue(body),
    });
  const q = () => new EnergyQuery({ network: Network.POLYGON });

  it("selects the transfer fields and reports a valid proposal as not stale", async () => {
    const project = {
      id: "7",
      watcher: { id: "1", name: "A", owner: ADDR1.toUpperCase().replace("0X", "0x") },
      pendingTransferTo: { id: "2", name: "B" },
      pendingTransferProposer: ADDR1,
    };
    const fetchMock = respond({ data: { project } });
    vi.stubGlobal("fetch", fetchMock);
    expect(await q().getPendingProjectTransfer("7")).toEqual({ ...project, stale: false });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.variables).toEqual({ id: "7" });
    expect(body.query).toContain("pendingTransferTo { id name }");
    expect(body.query).toContain("pendingTransferProposer");
    expect(body.query).toContain("watcher { id name owner }");
  });

  it("flags a proposal whose proposer no longer owns the source watcher as stale", async () => {
    const project = {
      id: "7",
      watcher: { id: "1", name: "A", owner: ADDR2 },
      pendingTransferTo: { id: "2", name: "B" },
      pendingTransferProposer: ADDR1,
    };
    vi.stubGlobal("fetch", respond({ data: { project } }));
    expect((await q().getPendingProjectTransfer("7"))?.stale).toBe(true);
  });

  it("reports no proposal as not stale, and an unknown project as null", async () => {
    const project = {
      id: "7",
      watcher: { id: "1", name: "A", owner: ADDR2 },
      pendingTransferTo: null,
      pendingTransferProposer: null,
    };
    vi.stubGlobal("fetch", respond({ data: { project } }));
    expect((await q().getPendingProjectTransfer("7"))?.stale).toBe(false);
    vi.stubGlobal("fetch", respond({ data: { project: null } }));
    expect(await q().getPendingProjectTransfer("8")).toBeNull();
  });

  it("maps an old subgraph's missing-field error to a transfer-specific message", async () => {
    vi.stubGlobal(
      "fetch",
      respond({ errors: [{ message: "Type `Project` has no field `pendingTransferTo`" }] }),
    );
    const err = await q()
      .getPendingProjectTransfer("7")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubgraphSuspensionFieldsMissingError);
    expect((err as Error).message).toContain("predates the registry v2 project-transfer fields");
    expect(isSubgraphMissingSuspensionFields(err)).toBe(true);
  });
});
