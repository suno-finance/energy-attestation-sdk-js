import type { Interface } from "ethers";

/**
 * All known contract revert error names from the EnergyRegistry and EnergyAttestationResolver.
 * Use these constants for safe, refactor-proof error handling instead of raw strings.
 *
 * @example
 * ```ts
 * } catch (e) {
 *   if (e instanceof ContractRevertError && e.errorName === ContractErrorCode.ProjectNotRegistered) {
 *     // handle it
 *   }
 * }
 * ```
 */
export const ContractErrorCode = {
  // Registry errors
  AttestationAlreadyReplaced: "AttestationAlreadyReplaced",
  AttestationNotFound: "AttestationNotFound",
  AttesterAlreadyAuthorized: "AttesterAlreadyAuthorized",
  AttesterNotAuthorized: "AttesterNotAuthorized",
  AttestationRecordExists: "AttestationRecordExists",
  DirectRevocationBlocked: "DirectRevocationBlocked",
  EmptyAttesterArray: "EmptyAttesterArray",
  EnergyTypeAlreadyRegistered: "EnergyTypeAlreadyRegistered",
  EnergyTypeNotRegistered: "EnergyTypeNotRegistered",
  EnergyValueTooLarge: "EnergyValueTooLarge",
  InvalidEnergyType: "InvalidEnergyType",
  InvalidPeriod: "InvalidPeriod",
  NoPendingProjectTransfer: "NoPendingProjectTransfer",
  NonSequentialAttestation: "NonSequentialAttestation",
  // UUPS proxy errors (registry)
  InvalidInitialization: "InvalidInitialization",
  UUPSUnauthorizedCallContext: "UUPSUnauthorizedCallContext",
  ERC1967InvalidImplementation: "ERC1967InvalidImplementation",
  // Ownable errors
  OwnableInvalidOwner: "OwnableInvalidOwner",
  OwnableUnauthorizedAccount: "OwnableUnauthorizedAccount",
  PeriodAlreadyAttested: "PeriodAlreadyAttested",
  PeriodStartAlreadyAttested: "PeriodStartAlreadyAttested",
  ProjectNotRegistered: "ProjectNotRegistered",
  ProposalTargetMismatch: "ProposalTargetMismatch",
  ReplacementPeriodMismatch: "ReplacementPeriodMismatch",
  ReplacementUidEqualsOld: "ReplacementUidEqualsOld",
  StaleProjectTransfer: "StaleProjectTransfer",
  UnauthorizedEnergyTypeAdmin: "UnauthorizedEnergyTypeAdmin",
  UnauthorizedPendingEnergyTypeAdmin: "UnauthorizedPendingEnergyTypeAdmin",
  UnauthorizedPendingWatcherOwner: "UnauthorizedPendingWatcherOwner",
  UnauthorizedResolver: "UnauthorizedResolver",
  UnauthorizedWatcherOwner: "UnauthorizedWatcherOwner",
  WatcherIsSuspended: "WatcherIsSuspended",
  WatcherNotRegistered: "WatcherNotRegistered",
  WatcherNotSuspended: "WatcherNotSuspended",
  ZeroAddress: "ZeroAddress",
  ZeroAttestationUid: "ZeroAttestationUid",
  // Resolver errors
  AccessDenied: "AccessDenied",
  EnforcedPause: "EnforcedPause",
  ExpectedPause: "ExpectedPause",
  InsufficientValue: "InsufficientValue",
  InvalidEAS: "InvalidEAS",
  InvalidLength: "InvalidLength",
  InvalidMethod: "InvalidMethod",
  InvalidReadingCount: "InvalidReadingCount",
  InvalidReadingInterval: "InvalidReadingInterval",
  InvalidReadingsLength: "InvalidReadingsLength",
  InvalidTimestamps: "InvalidTimestamps",
  NotPayable: "NotPayable",
  ReplacementProjectMismatch: "ReplacementProjectMismatch",
  TimestampOverflow: "TimestampOverflow",
  UnauthorizedAttester: "UnauthorizedAttester",
  // Standard Solidity errors; produced by `decodeRevertData` only
  Error: "Error", // revert("reason"): args { message }
  Panic: "Panic", // assert / arithmetic / bounds: args { code } (decimal string)
} as const;

export type ContractErrorCode = (typeof ContractErrorCode)[keyof typeof ContractErrorCode];

type ErrorArgs = Record<string, unknown>;

/**
 * Human-readable explanations of the registry v2 revert reasons that need more than
 * their name to act on. Keys are `ContractErrorCode` values; arguments are the decoded
 * revert arguments (bigints already stringified). Errors not listed here have no entry.
 */
const CONTRACT_ERROR_DESCRIPTIONS: Record<string, (a: ErrorArgs) => string> = {
  WatcherIsSuspended: (a) =>
    `Watcher ${a.watcherId} is suspended: new attestations, registerProject, proposeProjectTransfer and acceptProjectTransfer involving it are blocked (replacements and cancelProjectTransfer are still allowed). Ask the registry owner to unsuspend it. If you are the registry owner trying to suspend it, it already is.`,
  WatcherNotSuspended: (a) =>
    `Watcher ${a.watcherId} is not suspended, so it cannot be unsuspended.`,
  UnauthorizedPendingWatcherOwner: (a) =>
    `${a.caller} is not the pending owner of watcher ${a.watcherId}. Ownership transfers are two-step: the current owner proposes, then the proposed address accepts.`,
  UnauthorizedPendingEnergyTypeAdmin: (a) =>
    `${a.caller} is not the pending energy type admin. The current admin must propose this address first (transferEnergyTypeAdmin), then this address accepts.`,
  ZeroAddress: () => "The zero address is not allowed as the proposed new owner or admin.",
  EnergyTypeAlreadyRegistered: (a) =>
    `Energy type ${a.id} is already registered. Remove it first to rename it, and never reuse an id for a different energy source.`,
  EnergyValueTooLarge: (a) =>
    `Energy value ${a.energyWh} Wh does not fit in uint192 (the registry stores each attestation total in 192 bits).`,
  InvalidPeriod: (a) =>
    `Invalid period: toTimestamp (${a.toTimestamp}) must be greater than fromTimestamp (${a.fromTimestamp}).`,
  ZeroAttestationUid: () => "The registry received a zero attestation UID (resolver bug).",
  AttestationRecordExists: (a) =>
    `Attestation UID ${a.uid} already has a registry record (UID reuse by a non-standard resolver).`,
  NoPendingProjectTransfer: (a) =>
    `Project ${a.projectId} has no pending transfer (or is unknown): the source watcher owner must call proposeProjectTransfer first.`,
  ProposalTargetMismatch: (a) =>
    `The pending transfer of project ${a.projectId} now targets watcher ${a.pendingToWatcherId}, not ${a.expectedToWatcherId}: the source owner proposed again. Review the new proposal (sdk.read.getPendingProjectTransfer) before accepting.`,
  StaleProjectTransfer: (a) =>
    `The pending transfer of project ${a.projectId} is stale: the project is no longer under the proposal's source watcher, or that watcher's owner is no longer the proposer. The current source owner must cancel it or propose again.`,
  ReplacementUidEqualsOld: (a) =>
    `A replacement cannot reuse the UID it replaces (${a.uid}); a resolver bug or non-standard resolver.`,
};

/**
 * Returns a clear explanation for a registry revert reason, or `undefined` when none is
 * written for it. Used for `ContractRevertError.description`.
 */
export function describeContractError(errorName: string, errorArgs: ErrorArgs): string | undefined {
  return CONTRACT_ERROR_DESCRIPTIONS[errorName]?.(errorArgs);
}

export class EnergySDKError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnergySDKError";
  }
}

export class ConfigurationError extends EnergySDKError {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

/**
 * Thrown by the opt-in suspension calls of `EnergyQuery` (`includeSuspension`, `suspended`,
 * `includeWatcherSuspension`, `getWatcherSuspension`) when the subgraph deployment has no
 * registry v2 suspension fields. The raw GraphQL error is attached as `cause`.
 * `isSubgraphMissingSuspensionFields` recognises this class as well as the raw GraphQL texts.
 */
export class SubgraphSuspensionFieldsMissingError extends EnergySDKError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "SubgraphSuspensionFieldsMissingError";
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export class ContractRevertError extends EnergySDKError {
  /**
   * Plain-language explanation of the revert, when the SDK has one (registry v2 reasons such
   * as `WatcherIsSuspended`, `UnauthorizedPendingWatcherOwner`, `ZeroAddress`...).
   * `message` is unchanged and always `Contract reverted: <name> (source: <source>)`.
   */
  public readonly description: string | undefined;

  /**
   * The last transaction hash the SDK received from the node for this call, same semantics as
   * `TransactionError.txHash`: set when a transaction was broadcast and then reverted (or an
   * earlier retry attempt was broadcast); `undefined` when the SDK never received a hash (for
   * example a revert found while estimating gas) and for errors from `decodeRevertData`.
   */
  public readonly txHash?: string;

  constructor(
    public readonly errorName: string,
    public readonly errorArgs: Record<string, unknown>,
    public readonly rawData: string,
    /**
     * The FIRST ABI whose error list contains the selector (registry before resolver). It is not
     * proof of which contract reverted: three selectors exist in both ABIs, and some resolver
     * errors come from EAS's `SchemaResolver` base. See `matchedSources` for every match.
     */
    public readonly source: "resolver" | "registry" | "unknown",
    /**
     * Only `decodeRevertData` computes every ABI that contains the selector (`[]` when none).
     * Errors thrown by the write methods (`decodeContractError`) carry just `[source]` (`[]` for
     * `"unknown"`), even when the selector is in both ABIs.
     */
    public readonly matchedSources: readonly ("registry" | "resolver")[] = source === "unknown"
      ? []
      : [source],
    txHash?: string,
  ) {
    super(`Contract reverted: ${errorName} (source: ${source})`);
    this.name = "ContractRevertError";
    if (txHash !== undefined) this.txHash = txHash;
    this.description = describeContractError(errorName, errorArgs);
  }
}

export class TransactionError extends EnergySDKError {
  /**
   * The last transaction hash the SDK received from the node for this call (for example when a
   * timeout or dropped connection hit while waiting for the receipt). Look it up on a block
   * explorer or with `provider.getTransactionReceipt(txHash)` to learn whether it was mined.
   * `undefined` means the SDK never received a hash; it does NOT prove that nothing was
   * broadcast (for example the response to `eth_sendRawTransaction` may have been lost).
   * With retries, an earlier attempt's hash is kept if a later attempt fails before sending.
   */
  public readonly txHash?: string;

  constructor(
    message: string,
    public readonly originalError: unknown,
    txHash?: string,
  ) {
    super(message);
    this.name = "TransactionError";
    if (txHash !== undefined) this.txHash = txHash;
  }
}

/**
 * Thrown by a write when `tx.receiptTimeoutMs` elapsed before the receipt arrived. It is a
 * `TransactionError` whose `txHash` is the hash of the transaction that was being waited for (or,
 * if that attempt returned no hash, the last hash the SDK received for the call): the transaction
 * was broadcast and **may still be mined**. Look it up
 * (`provider.getTransactionReceipt(txHash)`) before sending the call again.
 */
export class ReceiptTimeoutError extends TransactionError {
  constructor(
    txHash: string | undefined,
    public readonly timeoutMs: number,
    originalError?: unknown,
  ) {
    super(
      `Timed out after ${timeoutMs} ms waiting for the receipt of transaction ${txHash ?? "(hash unknown)"}; it was broadcast and may still be mined: check it before sending again`,
      originalError,
      txHash,
    );
    this.name = "ReceiptTimeoutError";
  }
}

export function decodeContractError(
  error: unknown,
  registryInterface: Interface,
  resolverInterface: Interface,
  txHash?: string,
): ContractRevertError | TransactionError {
  // Already an SDK error (for example a ReceiptTimeoutError): keep it as it is.
  if (error instanceof ContractRevertError || error instanceof TransactionError) return error;

  const err = error as { data?: string; message?: string };
  const data = err.data;

  if (data) {
    try {
      const decoded = registryInterface.parseError(data);
      if (decoded) {
        const args: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(decoded.args.toObject())) {
          args[key] = typeof value === "bigint" ? value.toString() : value;
        }
        return new ContractRevertError(decoded.name, args, data, "registry", undefined, txHash);
      }
    } catch {
      // Not a registry error, try resolver
    }

    try {
      const decoded = resolverInterface.parseError(data);
      if (decoded) {
        const args: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(decoded.args.toObject())) {
          args[key] = typeof value === "bigint" ? value.toString() : value;
        }
        return new ContractRevertError(decoded.name, args, data, "resolver", undefined, txHash);
      }
    } catch {
      // Not a resolver error either
    }

    return new ContractRevertError("UnknownError", {}, data, "unknown", undefined, txHash);
  }

  return new TransactionError(err.message ?? "Transaction failed", error, txHash);
}
