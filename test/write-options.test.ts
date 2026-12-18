/**
 * Per-call write options: `{ onTransactionSent?, receiptTimeoutMs? }` as the last argument of every
 * write method, overriding the SDK-level `tx` values for that call only.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ZeroAddress, ZeroHash } from "ethers";
import { withWriteOptions } from "../src/utils/transaction.js";
import { ConfigurationError, ReceiptTimeoutError, type TransactionError } from "../src/errors.js";
import { WatcherModule } from "../src/modules/WatcherModule.js";
import { ProjectModule } from "../src/modules/ProjectModule.js";
import { AttesterModule } from "../src/modules/AttesterModule.js";
import { EnergyTypeModule } from "../src/modules/EnergyTypeModule.js";
import { AttestationModule } from "../src/modules/AttestationModule.js";
import { encodeAttestationData } from "../src/encoding.js";
import type { AttestParams, SDKContext, WriteOptions } from "../src/types.js";
import { createMockAttestReceipt, createMockContext, getMock } from "./helpers/mocks.js";

const HASH = "0x" + "11".repeat(32);
const HASH2 = "0x" + "22".repeat(32);
const ADDR = "0x" + "33".repeat(20);
const REF_UID = "0x" + "ee".repeat(32);
const PARAMS: AttestParams = {
  projectId: 1,
  readings: [1n],
  readingIntervalMinutes: 60,
  fromTimestamp: 1_700_000_000,
  method: "iot",
};
const never = () => new Promise<never>(() => undefined);

function ctxWith(tx: Partial<SDKContext["tx"]> = {}): SDKContext {
  return createMockContext({
    tx: { minPriorityFeeGwei: 25, maxFeeMultiplier: 2, retryCount: 0, retryDelayMs: 0, ...tx },
  });
}

function sentTx(hash = HASH, receipt: unknown = { hash, logs: [] }) {
  return { hash, wait: vi.fn().mockResolvedValue(receipt) };
}

afterEach(() => {
  vi.useRealTimers();
});

type Write = {
  name: string;
  contract: "registry" | "eas";
  method: string;
  run: (ctx: SDKContext, options?: WriteOptions) => Promise<unknown>;
  setup?: (ctx: SDKContext) => void;
};

const registryWrites: Write[] = [
  ["createWatcher", "registerWatcher", (c, o) => new WatcherModule(c).createWatcher("w", o)],
  [
    "transferWatcherOwnership",
    "transferWatcherOwnership",
    (c, o) => new WatcherModule(c).transferWatcherOwnership(1, ADDR, o),
  ],
  [
    "acceptWatcherOwnership",
    "acceptWatcherOwnership",
    (c, o) => new WatcherModule(c).acceptWatcherOwnership(1, o),
  ],
  ["suspendWatcher", "suspendWatcher", (c, o) => new WatcherModule(c).suspendWatcher(1, "r", o)],
  ["unsuspendWatcher", "unsuspendWatcher", (c, o) => new WatcherModule(c).unsuspendWatcher(1, o)],
  ["createProject", "registerProject", (c, o) => new ProjectModule(c).createProject(1, "p", 0, o)],
  [
    "deregisterProject",
    "deregisterProject",
    (c, o) => new ProjectModule(c).deregisterProject(1, o),
  ],
  [
    "proposeProjectTransfer",
    "proposeProjectTransfer",
    (c, o) => new ProjectModule(c).proposeProjectTransfer(1, 2, o),
  ],
  [
    "acceptProjectTransfer",
    "acceptProjectTransfer",
    (c, o) => new ProjectModule(c).acceptProjectTransfer(1, 2, o),
  ],
  [
    "cancelProjectTransfer",
    "cancelProjectTransfer",
    (c, o) => new ProjectModule(c).cancelProjectTransfer(1, o),
  ],
  [
    "setProjectMetadataURI",
    "setProjectMetadataURI",
    (c, o) => new ProjectModule(c).setProjectMetadataURI(1, "ipfs://x", o),
  ],
  ["addAttester", "addAttester", (c, o) => new AttesterModule(c).addAttester(1, ADDR, o)],
  ["removeAttester", "removeAttester", (c, o) => new AttesterModule(c).removeAttester(1, ADDR, o)],
  ["addAttesters", "addAttesters", (c, o) => new AttesterModule(c).addAttesters(1, [ADDR], o)],
  [
    "removeAttesters",
    "removeAttesters",
    (c, o) => new AttesterModule(c).removeAttesters(1, [ADDR], o),
  ],
  [
    "addWatcherAttester",
    "addWatcherAttester",
    (c, o) => new AttesterModule(c).addWatcherAttester(1, ADDR, o),
  ],
  [
    "removeWatcherAttester",
    "removeWatcherAttester",
    (c, o) => new AttesterModule(c).removeWatcherAttester(1, ADDR, o),
  ],
  [
    "registerEnergyType",
    "registerEnergyType",
    (c, o) => new EnergyTypeModule(c).registerEnergyType(20, "x", o),
  ],
  [
    "removeEnergyType",
    "removeEnergyType",
    (c, o) => new EnergyTypeModule(c).removeEnergyType(20, o),
  ],
  [
    "transferEnergyTypeAdmin",
    "transferEnergyTypeAdmin",
    (c, o) => new EnergyTypeModule(c).transferEnergyTypeAdmin(ADDR, o),
  ],
  [
    "acceptEnergyTypeAdmin",
    "acceptEnergyTypeAdmin",
    (c, o) => new EnergyTypeModule(c).acceptEnergyTypeAdmin(o),
  ],
].map(([name, method, run]) => ({
  name: name as string,
  contract: "registry" as const,
  method: method as string,
  run: run as Write["run"],
}));

const attestationWrites: Write[] = [
  {
    name: "attest",
    contract: "eas",
    method: "attest",
    run: (c, o) => new AttestationModule(c).attest(PARAMS, o),
  },
  {
    name: "attestBatch",
    contract: "eas",
    method: "multiAttest",
    run: (c, o) => new AttestationModule(c).attestBatch([PARAMS], o),
  },
  {
    name: "attestZeroPeriod",
    contract: "eas",
    method: "attest",
    run: (c, o) => new AttestationModule(c).attestZeroPeriod({ projectId: 1, interval: 60 }, o),
    setup: (c) => getMock(c.registry, "getProjectLastTimestamp").mockResolvedValue(1_700_000_000n),
  },
  {
    name: "revokeAttestation",
    contract: "eas",
    method: "revoke",
    run: (c, o) => new AttestationModule(c).revokeAttestation(REF_UID, o),
  },
];

function byName(name: string): Write {
  const write = [...registryWrites, ...attestationWrites].find((w) => w.name === name);
  if (!write) throw new Error(`no write ${name}`);
  return write;
}

function mockOriginal(ctx: SDKContext) {
  getMock(ctx.eas, "getAttestation").mockResolvedValue({
    uid: REF_UID,
    schema: ZeroHash,
    time: 0n,
    expirationTime: 0n,
    revocationTime: 0n,
    refUID: ZeroHash,
    recipient: ZeroAddress,
    attester: ZeroAddress,
    revocable: true,
    data: encodeAttestationData(PARAMS),
  });
  getMock(ctx.registry, "getReplacementUID").mockResolvedValue(ZeroHash);
}

describe("per-call onTransactionSent", () => {
  it.each([...registryWrites, ...attestationWrites])(
    "$name: the per-call hook replaces the SDK-level one for that call only",
    async ({ contract, method, run, setup }) => {
      const sdkHook = vi.fn();
      const callHook = vi.fn();
      const ctx = ctxWith({ onTransactionSent: sdkHook });
      setup?.(ctx);
      getMock(ctx[contract], method).mockResolvedValue(sentTx(HASH, createMockAttestReceipt()));

      // createWatcher/createProject may then throw for the missing event: the hook already fired.
      await run(ctx, { onTransactionSent: callHook }).catch(() => undefined);
      expect(callHook).toHaveBeenCalledExactlyOnceWith(HASH);
      expect(sdkHook).not.toHaveBeenCalled();

      // The next call without options is back on the SDK-level hook.
      await run(ctx).catch(() => undefined);
      expect(sdkHook).toHaveBeenCalledExactlyOnceWith(HASH);
      expect(callHook).toHaveBeenCalledTimes(1);
    },
  );

  it("overwriteAttestation: the per-call hook fires once per broadcast (replacement, then revoke)", async () => {
    const sdkHook = vi.fn();
    const callHook = vi.fn();
    const ctx = ctxWith({ onTransactionSent: sdkHook });
    mockOriginal(ctx);
    getMock(ctx.eas, "attest").mockResolvedValue(sentTx(HASH, createMockAttestReceipt()));
    getMock(ctx.eas, "revoke").mockResolvedValue(sentTx(HASH2));

    await new AttestationModule(ctx).overwriteAttestation(
      { ...PARAMS, refUID: REF_UID },
      { onTransactionSent: callHook },
    );
    expect(callHook.mock.calls).toEqual([[HASH], [HASH2]]);
    expect(sdkHook).not.toHaveBeenCalled();
  });

  it("a field left undefined keeps the SDK-level value", async () => {
    const sdkHook = vi.fn();
    const ctx = ctxWith({ onTransactionSent: sdkHook });
    getMock(ctx.registry, "cancelProjectTransfer").mockResolvedValue(sentTx());
    await new ProjectModule(ctx).cancelProjectTransfer(1, { receiptTimeoutMs: 5000 });
    expect(sdkHook).toHaveBeenCalledExactlyOnceWith(HASH);
  });

  it("a throwing or rejecting per-call hook does not break the write", async () => {
    const ctx = ctxWith();
    getMock(ctx.registry, "proposeProjectTransfer").mockResolvedValue(sentTx());
    const mod = new ProjectModule(ctx);
    await expect(
      mod.proposeProjectTransfer(1, 2, {
        onTransactionSent: () => {
          throw new Error("hook bug");
        },
      }),
    ).resolves.toEqual({ txHash: HASH });
    await expect(
      mod.proposeProjectTransfer(1, 2, {
        onTransactionSent: (async () => {
          throw new Error("async hook bug");
        }) as unknown as (h: string) => void,
      }),
    ).resolves.toEqual({ txHash: HASH });
  });

  it("estimate*Gas takes no options and never calls the hook", async () => {
    const sdkHook = vi.fn();
    const ctx = ctxWith({ onTransactionSent: sdkHook });
    (
      getMock(ctx.registry, "proposeProjectTransfer") as unknown as {
        estimateGas: ReturnType<typeof vi.fn>;
      }
    ).estimateGas.mockResolvedValue(21_000n);
    (
      getMock(ctx.eas, "attest") as unknown as { estimateGas: ReturnType<typeof vi.fn> }
    ).estimateGas.mockResolvedValue(90_000n);
    await expect(new ProjectModule(ctx).estimateProposeProjectTransferGas(1, 2)).resolves.toBe(
      21_000n,
    );
    await expect(new AttestationModule(ctx).estimateAttestGas(PARAMS)).resolves.toBe(90_000n);
    expect(sdkHook).not.toHaveBeenCalled();
    expect(new ProjectModule(ctx).estimateProposeProjectTransferGas.length).toBe(2);
    expect(new AttestationModule(ctx).estimateAttestGas.length).toBe(1);
  });
});

describe("per-call receiptTimeoutMs", () => {
  it.each([byName("proposeProjectTransfer"), ...attestationWrites])(
    "$name: the per-call bound replaces the SDK-level one",
    async ({ contract, method, run, setup }) => {
      vi.useFakeTimers();
      const ctx = ctxWith({ receiptTimeoutMs: 60_000, retryCount: 3 });
      setup?.(ctx);
      const send = getMock(ctx[contract], method).mockResolvedValue({ hash: HASH, wait: never });
      const p = run(ctx, { receiptTimeoutMs: 500 }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(500);
      const err = await p;
      expect(err).toBeInstanceOf(ReceiptTimeoutError);
      expect((err as ReceiptTimeoutError).timeoutMs).toBe(500);
      expect((err as TransactionError).txHash).toBe(HASH);
      // Never retried, whatever the SDK-level retryCount.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("overwriteAttestation: the bound applies to the revoke too", async () => {
    vi.useFakeTimers();
    const ctx = ctxWith();
    mockOriginal(ctx);
    getMock(ctx.eas, "attest").mockResolvedValue(sentTx(HASH, createMockAttestReceipt()));
    getMock(ctx.eas, "revoke").mockResolvedValue({ hash: HASH2, wait: never });
    const p = new AttestationModule(ctx)
      .overwriteAttestation({ ...PARAMS, refUID: REF_UID }, { receiptTimeoutMs: 500 })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(500);
    const err = await p;
    expect(err).toBeInstanceOf(ReceiptTimeoutError);
    expect((err as TransactionError).txHash).toBe(HASH2);
  });
});

describe("per-call options validation", () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "rejects receiptTimeoutMs %s before sending anything",
    async (receiptTimeoutMs) => {
      for (const w of [
        byName("proposeProjectTransfer"),
        byName("attest"),
        byName("revokeAttestation"),
      ]) {
        const ctx = ctxWith();
        const send = getMock(ctx[w.contract], w.method).mockResolvedValue(sentTx());
        await expect(w.run(ctx, { receiptTimeoutMs })).rejects.toThrow(
          "options.receiptTimeoutMs must be an integer between 1 and 2147483647",
        );
        expect(send).not.toHaveBeenCalled();
      }
    },
  );

  it("accepts the setTimeout maximum, 2147483647", () => {
    const ctx = ctxWith();
    expect(withWriteOptions(ctx, { receiptTimeoutMs: 2_147_483_647 }).tx.receiptTimeoutMs).toBe(
      2_147_483_647,
    );
  });

  it("rejects a non-function onTransactionSent", async () => {
    const ctx = ctxWith();
    await expect(
      new ProjectModule(ctx).acceptProjectTransfer(1, 2, {
        onTransactionSent: "nope" as unknown as (h: string) => void,
      }),
    ).rejects.toThrow(ConfigurationError);
    expect(getMock(ctx.registry, "acceptProjectTransfer")).not.toHaveBeenCalled();
  });

  it("overwriteAttestation validates the options before its pre-flight reads", async () => {
    const ctx = ctxWith();
    await expect(
      new AttestationModule(ctx).overwriteAttestation(
        { ...PARAMS, refUID: REF_UID },
        { receiptTimeoutMs: 0 },
      ),
    ).rejects.toThrow(ConfigurationError);
    expect(getMock(ctx.eas, "getAttestation")).not.toHaveBeenCalled();
  });

  it("without options the context is reused as is", () => {
    const ctx = ctxWith();
    expect(withWriteOptions(ctx, undefined)).toBe(ctx);
  });

  it("createProject validates the options before the energy-type read", async () => {
    const ctx = ctxWith();
    getMock(ctx.registry, "isEnergyTypeRegistered").mockResolvedValue(false);
    await expect(
      new ProjectModule(ctx).createProject(1, "p", 99, { receiptTimeoutMs: 0 }),
    ).rejects.toThrow("options.receiptTimeoutMs must be an integer between 1 and 2147483647");
    expect(getMock(ctx.registry, "isEnergyTypeRegistered")).not.toHaveBeenCalled();
    expect(getMock(ctx.registry, "registerProject")).not.toHaveBeenCalled();
    expect(getMock(ctx.provider, "send")).not.toHaveBeenCalled();
  });

  it.each([null, 42, "x", true])(
    "options %s (plain JS) throws ConfigurationError, never a TypeError",
    async (bad) => {
      const options = bad as unknown as WriteOptions;
      expect(() => withWriteOptions(ctxWith(), options)).toThrow(
        new ConfigurationError("options must be an object"),
      );
      const ctx = ctxWith();
      const err = await new ProjectModule(ctx)
        .proposeProjectTransfer(1, 2, options)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConfigurationError);
      expect((err as Error).message).toBe("options must be an object");
      expect(getMock(ctx.registry, "proposeProjectTransfer")).not.toHaveBeenCalled();
      const attestErr = await new AttestationModule(ctx)
        .attest(PARAMS, options)
        .catch((e: unknown) => e);
      expect(attestErr).toBeInstanceOf(ConfigurationError);
      expect(getMock(ctx.eas, "attest")).not.toHaveBeenCalled();
    },
  );
});
