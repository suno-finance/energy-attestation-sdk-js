import type { SDKContext, WriteOptions, CreateProjectResult, TxResult } from "../types.js";
import type { EnergyType } from "../types.js";
import { ConfigurationError, decodeContractError } from "../errors.js";
import { sendTx, withWriteOptions } from "../utils/transaction.js";
import { findEventLog } from "../utils/events.js";
import { TOPIC0_PROJECT_REGISTERED } from "../constants.js";

export class ProjectModule {
  constructor(private ctx: SDKContext) {}

  /**
   * Registers a new energy project under a watcher.
   * @param watcherId - ID of the watcher that owns this project.
   * @param name - Human-readable name for the project.
   * @param energyType - Energy type enum value or numeric type ID.
   * @returns The assigned project ID and the transaction hash.
   * @throws {ConfigurationError} If the energy type is not registered, or if the event is not found in the receipt.
   * @throws {ContractRevertError} If the registry contract reverts (on registry v2, also
   *   `WatcherIsSuspended` when the watcher is suspended).
   */
  async createProject(
    watcherId: number | bigint,
    name: string,
    energyType: EnergyType | number,
    options?: WriteOptions,
  ): Promise<CreateProjectResult> {
    // Validate the options before any RPC read.
    const ctx = withWriteOptions(this.ctx, options);
    // energyType 0 (consumer) is always valid — the contract allows it without registration.
    const isRegistered =
      energyType === 0 || (await this.ctx.registry.isEnergyTypeRegistered(energyType));
    if (!isRegistered) {
      throw new ConfigurationError(`Energy type ${energyType} is not registered`);
    }

    const receipt = await sendTx(
      (overrides) => this.ctx.registry.registerProject(watcherId, name, energyType, overrides),
      ctx,
    );

    const parsed = findEventLog(receipt, this.ctx.registryInterface, TOPIC0_PROJECT_REGISTERED);
    if (parsed)
      return {
        projectId: BigInt(parsed.args[0]),
        name,
        energyType: Number(energyType),
        txHash: receipt.hash,
      };
    throw new ConfigurationError(
      `ProjectRegistered event not found in transaction (tx: ${receipt.hash}) — project ID could not be determined`,
    );
  }

  /**
   * Deregisters a project, preventing future attestations.
   * @param projectId - The numeric ID of the project to deregister.
   * @returns The transaction hash.
   * @throws {ContractRevertError} If the contract reverts (e.g. caller is not the watcher owner).
   */
  async deregisterProject(projectId: number | bigint, options?: WriteOptions): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.deregisterProject(projectId, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Step 1 of 2 (registry v2): proposes moving a project to another watcher. Only the owner of
   * the project's current (source) watcher can call it. Nothing moves yet: the owner of the
   * target watcher must call {@link ProjectModule.acceptProjectTransfer} from its own signer.
   * A new proposal overwrites the pending one; read it with `sdk.read.getPendingProjectTransfer`.
   * Emits `ProjectTransferProposed(projectId, fromWatcherId, toWatcherId, proposer)`.
   * Against a v1 proxy this function does not exist (revert without data); v1's one-step
   * `transferProject` is not exposed by this SDK version.
   *
   * @param projectId - The numeric ID of the project to transfer.
   * @param toWatcherId - The numeric ID of the target watcher.
   * @returns The transaction hash.
   * @throws {ContractRevertError} In the order the registry checks them: `ProjectNotRegistered`
   *   (unknown or deregistered), `UnauthorizedWatcherOwner` (caller is not the source watcher
   *   owner), `WatcherNotRegistered` (target), `WatcherIsSuspended` (source, then target).
   */
  async proposeProjectTransfer(
    projectId: number | bigint,
    toWatcherId: number | bigint,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.proposeProjectTransfer(projectId, toWatcherId, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Step 2 of 2 (registry v2): the owner of the target watcher accepts a pending project
   * transfer. `expectedToWatcherId` must be the target watcher of the pending proposal (read it
   * with `sdk.read.getPendingProjectTransfer`); the registry reverts with
   * `ProposalTargetMismatch` otherwise, so a proposal changed in the meantime is never accepted by
   * mistake. Moves the project, its totals and its per-project attesters to the target watcher
   * and clears the proposal. Emits `ProjectTransferred(projectId, fromWatcherId, toWatcherId)`.
   *
   * **After accepting, review the project's attesters** (`EnergyQuery.getProjectAttesters`,
   * `sdk.read.isProjectAttester`, or the `AttesterAdded` events): the proposal does not fix the
   * attester list, so the source owner can still add per-project attesters between the proposal
   * and your accept. They come with the project and can attest under your watcher until you
   * remove them.
   *
   * Safe / multisig owner: encode the call and send it to the registry proxy from the Safe:
   * `new Interface(ENERGY_REGISTRY_ABI).encodeFunctionData("acceptProjectTransfer", [projectId, expectedToWatcherId])`.
   *
   * @param projectId - The numeric ID of the project with a pending proposal.
   * @param expectedToWatcherId - The target watcher you expect the proposal to name (yours).
   * @returns The transaction hash.
   * @throws {ContractRevertError} `ProjectNotRegistered`, `NoPendingProjectTransfer`,
   *   `ProposalTargetMismatch` (the pending target is not `expectedToWatcherId`),
   *   `UnauthorizedWatcherOwner` (caller is not the target watcher owner), `StaleProjectTransfer`
   *   (the project left the proposal's source watcher, or that watcher's owner is no longer the
   *   proposer), `WatcherIsSuspended` (source, then target), in that order.
   */
  async acceptProjectTransfer(
    projectId: number | bigint,
    expectedToWatcherId: number | bigint,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) =>
        this.ctx.registry.acceptProjectTransfer(projectId, expectedToWatcherId, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Withdraws a pending project transfer (registry v2). Only the owner of the project's current
   * (source) watcher can call it; allowed while either watcher is suspended and on a
   * deregistered project. Emits `ProjectTransferCancelled(projectId, fromWatcherId, toWatcherId)`.
   *
   * @param projectId - The numeric ID of the project with a pending proposal.
   * @returns The transaction hash.
   * @throws {ContractRevertError} `NoPendingProjectTransfer` (also for unknown projects), then
   *   `UnauthorizedWatcherOwner`.
   */
  async cancelProjectTransfer(
    projectId: number | bigint,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.cancelProjectTransfer(projectId, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Sets the metadata URI for a project (e.g. an IPFS or HTTPS link to project details).
   * @param projectId - The numeric ID of the project to update.
   * @param uri - The new metadata URI string.
   * @returns The transaction hash.
   * @throws {ContractRevertError} If the contract reverts.
   */
  async setProjectMetadataURI(
    projectId: number | bigint,
    uri: string,
    options?: WriteOptions,
  ): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.setProjectMetadataURI(projectId, uri, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Estimates the gas cost of `createProject`.
   * @param watcherId - The watcher ID to use in the estimate.
   * @param name - The project name to use in the estimate.
   * @param energyType - The energy type value to use in the estimate.
   * @returns Estimated gas units as a bigint.
   */
  async estimateCreateProjectGas(
    watcherId: number | bigint,
    name: string,
    energyType: EnergyType | number,
  ): Promise<bigint> {
    try {
      return await this.ctx.registry.registerProject.estimateGas(watcherId, name, energyType);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `deregisterProject`.
   * @param projectId - The project ID to use in the estimate.
   * @returns Estimated gas units as a bigint.
   */
  async estimateDeregisterProjectGas(projectId: number | bigint): Promise<bigint> {
    try {
      return await this.ctx.registry.deregisterProject.estimateGas(projectId);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `proposeProjectTransfer` (registry v2).
   * @param projectId - The project ID to use in the estimate.
   * @param toWatcherId - The target watcher ID to use in the estimate.
   * @returns Estimated gas units as a bigint.
   */
  async estimateProposeProjectTransferGas(
    projectId: number | bigint,
    toWatcherId: number | bigint,
  ): Promise<bigint> {
    try {
      return await this.ctx.registry.proposeProjectTransfer.estimateGas(projectId, toWatcherId);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `acceptProjectTransfer` (registry v2). Fails with the decoded
   * revert unless a proposal is pending and the signer owns the target watcher. The accept scans
   * the source watcher's project list, so its gas grows with that list.
   */
  async estimateAcceptProjectTransferGas(
    projectId: number | bigint,
    expectedToWatcherId: number | bigint,
  ): Promise<bigint> {
    try {
      return await this.ctx.registry.acceptProjectTransfer.estimateGas(
        projectId,
        expectedToWatcherId,
      );
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /** Estimates the gas cost of `cancelProjectTransfer` (registry v2). */
  async estimateCancelProjectTransferGas(projectId: number | bigint): Promise<bigint> {
    try {
      return await this.ctx.registry.cancelProjectTransfer.estimateGas(projectId);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `setProjectMetadataURI`.
   * @param projectId - The project ID to use in the estimate.
   * @param uri - The metadata URI to use in the estimate.
   * @returns Estimated gas units as a bigint.
   */
  async estimateSetProjectMetadataURIGas(projectId: number | bigint, uri: string): Promise<bigint> {
    try {
      return await this.ctx.registry.setProjectMetadataURI.estimateGas(projectId, uri);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }
}
