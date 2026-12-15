import { isAddress } from "ethers";
import type { SDKContext, WriteOptions, CreateWatcherResult, TxResult } from "../types.js";
import { ConfigurationError, decodeContractError } from "../errors.js";
import { sendTx, withWriteOptions } from "../utils/transaction.js";
import { findEventLog } from "../utils/events.js";
import { TOPIC0_WATCHER_REGISTERED } from "../constants.js";

export class WatcherModule {
  constructor(private ctx: SDKContext) {}

  /**
   * Registers a new watcher on-chain under the caller's address.
   * @param name - Human-readable display name for the watcher organisation.
   * @returns The assigned watcher ID and the transaction hash.
   * @throws {ConfigurationError} If the WatcherRegistered event is not found in the receipt.
   * @throws {ContractRevertError} If the registry contract reverts.
   */
  async createWatcher(name: string, options?: WriteOptions): Promise<CreateWatcherResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.registerWatcher(name, overrides),
      withWriteOptions(this.ctx, options),
    );

    const parsed = findEventLog(receipt, this.ctx.registryInterface, TOPIC0_WATCHER_REGISTERED);
    if (parsed) return { watcherId: BigInt(parsed.args[0]), name, txHash: receipt.hash };
    throw new ConfigurationError(
      `WatcherRegistered event not found in transaction (tx: ${receipt.hash}) — watcher ID could not be determined`,
    );
  }

  /**
   * Step 1 of 2: proposes a new owner for a watcher. Only the current watcher owner can call it.
   *
   * On a registry v2 proxy this does NOT move ownership: the proposed address must then call
   * {@link WatcherModule.acceptWatcherOwnership} from its own signer. The pending proposal is
   * readable with `sdk.read.getPendingWatcherOwner`, and a new proposal overwrites it.
   * Emits `WatcherOwnershipTransferStarted`; `WatcherOwnershipTransferred` fires on accept.
   * Against a v1 proxy the same call is a one-step transfer (no accept exists).
   *
   * @param watcherId - The numeric ID of the watcher to transfer.
   * @param newOwner - Valid, non-zero Ethereum address of the proposed owner.
   * @returns The transaction hash.
   * @throws {ConfigurationError} If `newOwner` is not a valid address.
   * @throws {ContractRevertError} If the caller is not the current owner (`UnauthorizedWatcherOwner`)
   *   or `newOwner` is the zero address (`ZeroAddress`).
   */
  async transferWatcherOwnership(
    watcherId: number | bigint,
    newOwner: string,
    options?: WriteOptions,
  ): Promise<TxResult> {
    if (!isAddress(newOwner)) {
      throw new ConfigurationError("newOwner must be a valid Ethereum address");
    }
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.transferWatcherOwnership(watcherId, newOwner, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Step 2 of 2 (registry v2+): the proposed owner accepts ownership of a watcher.
   * The SDK's signer must be the address passed to `transferWatcherOwnership`.
   * Safe / multisig owner: the SDK needs an ethers signer, so for a Safe encode the call and
   * send it to the registry proxy from the Safe (Transaction Builder, `value` 0):
   * `new Interface(ENERGY_REGISTRY_ABI).encodeFunctionData("acceptWatcherOwnership", [watcherId])`.
   * Emits `WatcherOwnershipTransferred` and clears the pending proposal.
   *
   * @param watcherId - The numeric ID of the watcher to accept.
   * @returns The transaction hash.
   * @throws {ContractRevertError} `UnauthorizedPendingWatcherOwner` if the signer is not the
   *   pending owner, `WatcherNotRegistered` for an unknown watcher.
   */
  async acceptWatcherOwnership(
    watcherId: number | bigint,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.acceptWatcherOwnership(watcherId, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Suspends a watcher (registry v2+). **Registry owner only** (the `owner()` of the registry
   * proxy): the SDK signer must be that account.
   * Safe / multisig owner: the SDK needs an ethers signer, so for a Safe encode the call and
   * send it to the registry proxy from the Safe (Transaction Builder, `value` 0):
   * `new Interface(ENERGY_REGISTRY_ABI).encodeFunctionData("suspendWatcher", [watcherId, reason])`.
   *
   * While suspended the watcher cannot record new attestations, register projects, or be the
   * source or target of a project transfer proposal or accept (`cancelProjectTransfer` stays
   * allowed); replacements, attester management and metadata stay
   * allowed. History is never deleted or altered and suspension itself does not touch
   * any total, but replacements stay allowed, so per-project/per-watcher totals can still change
   * while suspended. There is no
   * protocol-wide accumulator on-chain: indexers exclude suspended watchers from protocol-wide
   * figures. Emits `WatcherSuspended(watcherId, reason)`.
   *
   * @param watcherId - The watcher to suspend (must be registered and not already suspended).
   * @param reason - Free-text reason, published on-chain in the event.
   * @returns The transaction hash.
   * @throws {ContractRevertError} `OwnableUnauthorizedAccount` if the signer is not the registry
   *   owner, `WatcherNotRegistered`, or `WatcherIsSuspended` if already suspended.
   */
  async suspendWatcher(
    watcherId: number | bigint,
    reason: string,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.suspendWatcher(watcherId, reason, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Lifts a watcher's suspension (registry v2+). **Registry owner only.**
   * Safe / multisig owner: the SDK needs an ethers signer, so for a Safe encode the call and
   * send it to the registry proxy from the Safe (Transaction Builder, `value` 0):
   * `new Interface(ENERGY_REGISTRY_ABI).encodeFunctionData("unsuspendWatcher", [watcherId])`.
   * Emits `WatcherUnsuspended(watcherId)`.
   *
   * @param watcherId - The suspended watcher.
   * @returns The transaction hash.
   * @throws {ContractRevertError} `OwnableUnauthorizedAccount` if the signer is not the registry
   *   owner, `WatcherNotSuspended` if the watcher is not suspended.
   */
  async unsuspendWatcher(watcherId: number | bigint, options?: WriteOptions): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.unsuspendWatcher(watcherId, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Estimates the gas cost of `createWatcher`.
   * @param name - The watcher name to use in the estimate.
   * @returns Estimated gas units as a bigint.
   */
  async estimateCreateWatcherGas(name: string): Promise<bigint> {
    try {
      return await this.ctx.registry.registerWatcher.estimateGas(name);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `transferWatcherOwnership`.
   * @param watcherId - The watcher ID to transfer.
   * @param newOwner - Valid Ethereum address of the new owner.
   * @returns Estimated gas units as a bigint.
   * @throws {ConfigurationError} If `newOwner` is not a valid address.
   */
  async estimateTransferWatcherOwnershipGas(
    watcherId: number | bigint,
    newOwner: string,
  ): Promise<bigint> {
    if (!isAddress(newOwner)) {
      throw new ConfigurationError("newOwner must be a valid Ethereum address");
    }
    try {
      return await this.ctx.registry.transferWatcherOwnership.estimateGas(watcherId, newOwner);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `acceptWatcherOwnership` (registry v2+).
   * Fails with the decoded revert unless the signer is already the pending owner.
   */
  async estimateAcceptWatcherOwnershipGas(watcherId: number | bigint): Promise<bigint> {
    try {
      return await this.ctx.registry.acceptWatcherOwnership.estimateGas(watcherId);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /** Estimates the gas cost of `suspendWatcher` (registry v2+, registry owner only). */
  async estimateSuspendWatcherGas(watcherId: number | bigint, reason: string): Promise<bigint> {
    try {
      return await this.ctx.registry.suspendWatcher.estimateGas(watcherId, reason);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /** Estimates the gas cost of `unsuspendWatcher` (registry v2+, registry owner only). */
  async estimateUnsuspendWatcherGas(watcherId: number | bigint): Promise<bigint> {
    try {
      return await this.ctx.registry.unsuspendWatcher.estimateGas(watcherId);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }
}
