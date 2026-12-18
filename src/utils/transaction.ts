import type { SDKContext, WriteOptions } from "../types.js";
import { parseUnits } from "ethers";
import { ConfigurationError, decodeContractError, ReceiptTimeoutError } from "../errors.js";

/** Largest delay `setTimeout` honours (2^31 - 1 ms, about 24.8 days); larger values fire at once. */
export const MAX_RECEIPT_TIMEOUT_MS = 2_147_483_647;

/**
 * Validates `onTransactionSent` / `receiptTimeoutMs` (SDK-level `tx` or a per-call options object);
 * `label` prefixes the field name in the error message (e.g. `tx`, `options`).
 */
export function validateTxHooks(hooks: WriteOptions | undefined, label: string): void {
  if (
    hooks?.receiptTimeoutMs !== undefined &&
    !(
      Number.isSafeInteger(hooks.receiptTimeoutMs) &&
      hooks.receiptTimeoutMs > 0 &&
      hooks.receiptTimeoutMs <= MAX_RECEIPT_TIMEOUT_MS
    )
  ) {
    throw new ConfigurationError(
      `${label}.receiptTimeoutMs must be an integer between 1 and ${MAX_RECEIPT_TIMEOUT_MS} (milliseconds)`,
    );
  }
  if (hooks?.onTransactionSent !== undefined && typeof hooks.onTransactionSent !== "function") {
    throw new ConfigurationError(`${label}.onTransactionSent must be a function`);
  }
}

/**
 * The context for one write call: `ctx` itself without options, else a copy whose `tx` takes each
 * field the options set (a field left `undefined` keeps the SDK-level value). Validates the options
 * first, so an invalid value throws `ConfigurationError` before anything is sent.
 */
export function withWriteOptions(ctx: SDKContext, options: WriteOptions | undefined): SDKContext {
  if (options === undefined) return ctx;
  // Plain JS callers can pass anything: reject non-objects (null included) with a typed error.
  if (options === null || typeof options !== "object") {
    throw new ConfigurationError("options must be an object");
  }
  validateTxHooks(options, "options");
  return {
    ...ctx,
    tx: {
      ...ctx.tx,
      onTransactionSent: options.onTransactionSent ?? ctx.tx.onTransactionSent,
      receiptTimeoutMs: options.receiptTimeoutMs ?? ctx.tx.receiptTimeoutMs,
    },
  };
}

export interface TxReceipt {
  hash: string;
  logs: { topics: readonly string[]; data: string }[];
}

export interface TxOverrides {
  maxPriorityFeePerGas?: bigint;
  maxFeePerGas?: bigint;
  gasPrice?: bigint;
}

type RpcProvider = { send(method: string, params: unknown[]): Promise<string> };

function rpc(provider: SDKContext["provider"]): RpcProvider {
  return provider as unknown as RpcProvider;
}

/** The hash of a transaction response when it carries a non-empty one, else `undefined`. */
export function txHashOf(tx: unknown): string | undefined {
  const hash = (tx as { hash?: unknown } | null | undefined)?.hash;
  return typeof hash === "string" && hash !== "" ? hash : undefined;
}

export async function getTxOverrides(ctx: SDKContext): Promise<TxOverrides> {
  const multiplier = BigInt(Math.max(1, Math.floor(ctx.tx.maxFeeMultiplier)));

  // Legacy networks (e.g. Celo): call eth_gasPrice directly.
  // getFeeData() internally calls eth_maxPriorityFeePerGas which many networks
  // and wallet providers (MetaMask) don't support, producing noisy RPC warnings.
  if (ctx.gasStrategy === "legacy") {
    const gasPrice = BigInt(await rpc(ctx.provider).send("eth_gasPrice", []));
    return { gasPrice: gasPrice * multiplier };
  }

  // EIP-1559 path: derive fees from the latest block's baseFeePerGas.
  // Avoids getFeeData() and its eth_maxPriorityFeePerGas call entirely.
  const block = await rpc(ctx.provider).send("eth_getBlockByNumber", ["latest", false]);
  const baseFee = BigInt((block as unknown as { baseFeePerGas?: string }).baseFeePerGas ?? "0x0");
  const minPriority = parseUnits(String(ctx.tx.minPriorityFeeGwei), "gwei");
  const maxFeePerGas = baseFee * multiplier + minPriority;

  return {
    maxPriorityFeePerGas: minPriority,
    maxFeePerGas,
  };
}

/** A sent transaction as the SDK uses it (an ethers `ContractTransactionResponse` fits). */
export interface SentTx<R> {
  hash?: string;
  wait(confirms?: number, timeout?: number): Promise<R>;
}

function notifySent(ctx: SDKContext, hash: string): void {
  const cb = ctx.tx.onTransactionSent;
  if (!cb) return;
  try {
    const result: unknown = cb(hash);
    if (result instanceof Promise) result.catch(() => undefined);
  } catch {
    // A failing hook must not break a write whose transaction is already broadcast.
  }
}

/**
 * Reports the transaction hash through `ctx.tx.onTransactionSent`, then waits for the receipt.
 * Without `ctx.tx.receiptTimeoutMs` this is exactly `tx.wait()`. With it, the wait is bounded
 * and a timeout throws `ReceiptTimeoutError` (a `TransactionError` carrying the hash).
 */
export async function waitForReceipt<R>(tx: SentTx<R>, ctx: SDKContext): Promise<R> {
  const hash = txHashOf(tx);
  if (hash !== undefined) notifySent(ctx, hash);
  const timeoutMs = ctx.tx.receiptTimeoutMs;
  if (timeoutMs === undefined) return tx.wait();

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ReceiptTimeoutError(hash, timeoutMs)), timeoutMs);
    });
    // Inside the `try`, so a synchronous throw from `wait` still reaches `finally` (timer cleared);
    // the promise chain turns it into a rejection of `wait` rather than of the race setup.
    // Passing the timeout to ethers as well lets it stop polling for the receipt.
    const wait = Promise.resolve()
      .then(() => tx.wait(undefined, timeoutMs))
      .catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === "TIMEOUT") {
          throw new ReceiptTimeoutError(hash, timeoutMs, error);
        }
        throw error;
      });
    return await Promise.race([wait, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Executes a contract call, waits for the transaction receipt, and returns it.
 * Wraps contract errors into typed SDK errors via `decodeContractError`.
 * Retries transient failures up to `ctx.tx.retryCount` times with exponential backoff.
 * Does not retry when the error has a `.data` field (deterministic contract revert), nor after a
 * receipt timeout (the transaction may still be mined).
 */
export async function sendTx(
  call: (overrides?: TxOverrides) => Promise<SentTx<TxReceipt>>,
  ctx: SDKContext,
): Promise<TxReceipt> {
  const maxAttempts = 1 + (ctx.tx.retryCount ?? 0);
  const baseDelayMs = ctx.tx.retryDelayMs ?? 1000;

  let lastError: unknown;
  let sentHash: string | undefined;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (attempt - 1)));
    }
    try {
      const overrides = await getTxOverrides(ctx);
      const tx = await call(overrides);
      sentHash = txHashOf(tx) ?? sentHash;
      return await waitForReceipt(tx, ctx);
    } catch (error) {
      // Never retry a receipt timeout: the transaction may still be mined. If this attempt's
      // response carried no hash, report the hash an earlier attempt received.
      if (error instanceof ReceiptTimeoutError) {
        if (error.txHash === undefined && sentHash !== undefined) {
          throw new ReceiptTimeoutError(sentHash, error.timeoutMs, error.originalError);
        }
        throw error;
      }
      // Don't retry deterministic contract reverts (they have encoded error data).
      if (error != null && typeof error === "object" && "data" in error) {
        throw decodeContractError(error, ctx.registryInterface, ctx.resolverInterface, sentHash);
      }
      lastError = error;
    }
  }
  throw decodeContractError(lastError, ctx.registryInterface, ctx.resolverInterface, sentHash);
}
