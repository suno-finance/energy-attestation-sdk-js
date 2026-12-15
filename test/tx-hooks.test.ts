/**
 * Transaction hooks: `tx.onTransactionSent` and `tx.receiptTimeoutMs` (both opt-in; without them
 * writes behave exactly as before).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Wallet } from "ethers";
import { sendTx, waitForReceipt } from "../src/utils/transaction.js";
import { ReceiptTimeoutError, TransactionError } from "../src/errors.js";
import { AttestationModule } from "../src/modules/AttestationModule.js";
import { EnergySDK } from "../src/EnergySDK.js";
import { Network, type SDKContext } from "../src/types.js";
import { ConfigurationError } from "../src/errors.js";
import { createMockAttestReceipt, createMockContext, getMock } from "./helpers/mocks.js";

const HASH = "0x" + "11".repeat(32);
const receipt = { hash: HASH, logs: [] };
const baseTx = { minPriorityFeeGwei: 25, maxFeeMultiplier: 2, retryCount: 0, retryDelayMs: 0 };

function ctxWith(tx: Partial<SDKContext["tx"]>): SDKContext {
  return createMockContext({ tx: { ...baseTx, ...tx } });
}

const never = () => new Promise<never>(() => undefined);

afterEach(() => {
  vi.useRealTimers();
});

describe("onTransactionSent", () => {
  it("receives the hash before the receipt wait starts", async () => {
    const order: string[] = [];
    const ctx = ctxWith({ onTransactionSent: (h) => order.push(`sent ${h}`) });
    const wait = vi.fn(async () => {
      order.push("wait");
      return receipt;
    });
    await sendTx(async () => ({ hash: HASH, wait }), ctx);
    expect(order).toEqual([`sent ${HASH}`, "wait"]);
  });

  it("is not called when the node returned no hash", async () => {
    const cb = vi.fn();
    await sendTx(async () => ({ wait: async () => receipt }), ctxWith({ onTransactionSent: cb }));
    expect(cb).not.toHaveBeenCalled();
  });

  it("a throwing or rejecting hook does not break the write", async () => {
    const ctx = ctxWith({
      onTransactionSent: () => {
        throw new Error("hook bug");
      },
    });
    await expect(
      sendTx(async () => ({ hash: HASH, wait: async () => receipt }), ctx),
    ).resolves.toBe(receipt);
    const asyncCtx = ctxWith({
      onTransactionSent: (async () => {
        throw new Error("async hook bug");
      }) as unknown as (h: string) => void,
    });
    await expect(
      sendTx(async () => ({ hash: HASH, wait: async () => receipt }), asyncCtx),
    ).resolves.toBe(receipt);
  });

  it("fires for sdk.attestations writes too (twice for overwriteAttestation's two transactions)", async () => {
    const cb = vi.fn();
    const ctx = ctxWith({ onTransactionSent: cb });
    getMock(ctx.eas, "attest").mockResolvedValue({
      hash: HASH,
      wait: vi.fn().mockResolvedValue(createMockAttestReceipt()),
    });
    await new AttestationModule(ctx).attest({
      projectId: 1,
      readings: [1n],
      readingIntervalMinutes: 60,
      fromTimestamp: 1_700_000_000,
      method: "iot",
    });
    expect(cb).toHaveBeenCalledWith(HASH);
  });
});

describe("receiptTimeoutMs", () => {
  it("without it the wait is the plain tx.wait() (current behaviour)", async () => {
    const wait = vi.fn().mockResolvedValue(receipt);
    await waitForReceipt({ hash: HASH, wait }, ctxWith({}));
    expect(wait).toHaveBeenCalledWith();
  });

  it("passes the bound to ethers and returns the receipt when it arrives in time", async () => {
    const wait = vi.fn().mockResolvedValue(receipt);
    await expect(
      waitForReceipt({ hash: HASH, wait }, ctxWith({ receiptTimeoutMs: 5000 })),
    ).resolves.toBe(receipt);
    expect(wait).toHaveBeenCalledWith(undefined, 5000);
  });

  it("throws a TransactionError with the hash that says the transaction may still be mined", async () => {
    vi.useFakeTimers();
    const ctx = ctxWith({ receiptTimeoutMs: 1000 });
    const p = sendTx(async () => ({ hash: HASH, wait: never }), ctx).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    const err = await p;
    expect(err).toBeInstanceOf(ReceiptTimeoutError);
    expect(err).toBeInstanceOf(TransactionError);
    expect((err as TransactionError).txHash).toBe(HASH);
    expect((err as Error).message).toContain("may still be mined");
    expect((err as ReceiptTimeoutError).timeoutMs).toBe(1000);
  });

  it("maps ethers' own TIMEOUT error to the same ReceiptTimeoutError", async () => {
    const timeoutError = Object.assign(new Error("wait for transaction timeout"), {
      code: "TIMEOUT",
    });
    const err = await waitForReceipt(
      { hash: HASH, wait: vi.fn().mockRejectedValue(timeoutError) },
      ctxWith({ receiptTimeoutMs: 1000 }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReceiptTimeoutError);
    expect((err as TransactionError).originalError).toBe(timeoutError);
  });

  it("is never retried, even with retryCount > 0 (no re-broadcast)", async () => {
    vi.useFakeTimers();
    const call = vi.fn(async () => ({ hash: HASH, wait: never }));
    const ctx = ctxWith({ receiptTimeoutMs: 1000, retryCount: 3 });
    const p = sendTx(call, ctx).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toBeInstanceOf(ReceiptTimeoutError);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("bounds sdk.attestations writes and keeps the hash", async () => {
    vi.useFakeTimers();
    const ctx = ctxWith({ receiptTimeoutMs: 500 });
    getMock(ctx.eas, "attest").mockResolvedValue({ hash: HASH, wait: never });
    const p = new AttestationModule(ctx)
      .attest({
        projectId: 1,
        readings: [1n],
        readingIntervalMinutes: 60,
        fromTimestamp: 1_700_000_000,
        method: "iot",
      })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(500);
    const err = await p;
    expect(err).toBeInstanceOf(ReceiptTimeoutError);
    expect((err as TransactionError).txHash).toBe(HASH);
  });
});

describe("receiptTimeoutMs edge cases", () => {
  it("accepts the setTimeout maximum, 2147483647", async () => {
    const key = Wallet.createRandom().privateKey;
    const sdk = await EnergySDK.fromPrivateKey({
      privateKey: key,
      network: Network.AMOY,
      rpcUrl: "http://127.0.0.1:1",
      tx: { receiptTimeoutMs: 2_147_483_647 },
    }).catch((e: unknown) => e);
    expect(sdk).not.toBeInstanceOf(ConfigurationError);
  });

  it("a wait() that throws synchronously rejects the call and leaves no timer behind", async () => {
    vi.useFakeTimers();
    const syncError = new Error("sync wait failure");
    const err = await waitForReceipt(
      {
        hash: HASH,
        wait: () => {
          throw syncError;
        },
      },
      ctxWith({ receiptTimeoutMs: 1000 }),
    ).catch((e: unknown) => e);
    expect(err).toBe(syncError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a timeout on a retry attempt without a hash reports the earlier attempt's hash", async () => {
    vi.useFakeTimers();
    let attempt = 0;
    const call = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return { hash: HASH, wait: vi.fn().mockRejectedValue(new Error("connection reset")) };
      }
      return { wait: never };
    });
    const p = sendTx(call, ctxWith({ receiptTimeoutMs: 1000, retryCount: 1 })).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(5000);
    const err = await p;
    expect(err).toBeInstanceOf(ReceiptTimeoutError);
    expect((err as TransactionError).txHash).toBe(HASH);
    expect(call).toHaveBeenCalledTimes(2);
  });
});

describe("config validation", () => {
  const key = Wallet.createRandom().privateKey;
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "rejects receiptTimeoutMs %s",
    async (receiptTimeoutMs) => {
      await expect(
        EnergySDK.fromPrivateKey({
          privateKey: key,
          network: Network.AMOY,
          rpcUrl: "http://127.0.0.1:1",
          tx: { receiptTimeoutMs },
        }),
      ).rejects.toThrow(ConfigurationError);
    },
  );

  it("rejects a non-function onTransactionSent", async () => {
    await expect(
      EnergySDK.fromPrivateKey({
        privateKey: key,
        network: Network.AMOY,
        rpcUrl: "http://127.0.0.1:1",
        tx: { onTransactionSent: "nope" as unknown as (h: string) => void },
      }),
    ).rejects.toThrow("tx.onTransactionSent must be a function");
  });
});
