import { isAddress } from "ethers";
import type { SDKContext, WriteOptions, TxResult } from "../types.js";
import { ConfigurationError, decodeContractError } from "../errors.js";
import { sendTx, withWriteOptions } from "../utils/transaction.js";

export class EnergyTypeModule {
  constructor(private ctx: SDKContext) {}

  /**
   * Registers a new energy type on-chain.
   * Only callable by the energy type admin.
   * @param id - uint8 energy type ID (1–255; 0 is reserved for consumer).
   * @param name - Human-readable name for the energy type (e.g. "solar_pv").
   * @returns The transaction hash.
   * @throws {ConfigurationError} If `id` is 0 (reserved for consumer).
   * @throws {ContractRevertError} If the caller is not the energy type admin, or (registry v2+)
   *   the id is already registered (`EnergyTypeAlreadyRegistered`).
   */
  async registerEnergyType(id: number, name: string, options?: WriteOptions): Promise<TxResult> {
    if (id === 0) {
      throw new ConfigurationError(
        "Energy type ID 0 is reserved for consumer projects and cannot be registered",
      );
    }
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.registerEnergyType(id, name, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Removes an energy type from the registry.
   * Only callable by the energy type admin.
   * @param id - uint8 energy type ID to remove.
   * @returns The transaction hash.
   * @throws {ContractRevertError} If the caller is not the energy type admin.
   */
  async removeEnergyType(id: number, options?: WriteOptions): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.removeEnergyType(id, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Step 1 of 2: proposes a new energy type admin. Only callable by the current admin.
   *
   * On a registry v2 proxy this does NOT move the role: the proposed address must then call
   * {@link EnergyTypeModule.acceptEnergyTypeAdmin} from its own signer. The pending proposal is
   * readable with `sdk.read.getPendingEnergyTypeAdmin`, and a new proposal overwrites it.
   * Emits `EnergyTypeAdminTransferStarted`; `EnergyTypeAdminTransferred` fires on accept.
   * Against a v1 proxy the same call is a one-step transfer (no accept exists).
   *
   * @param newAdmin - Valid, non-zero Ethereum address of the proposed admin.
   * @returns The transaction hash.
   * @throws {ConfigurationError} If `newAdmin` is not a valid Ethereum address.
   * @throws {ContractRevertError} If the caller is not the current energy type admin
   *   (`UnauthorizedEnergyTypeAdmin`) or `newAdmin` is the zero address (`ZeroAddress`).
   */
  async transferEnergyTypeAdmin(newAdmin: string, options?: WriteOptions): Promise<TxResult> {
    if (!isAddress(newAdmin)) {
      throw new ConfigurationError("newAdmin must be a valid Ethereum address");
    }
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.transferEnergyTypeAdmin(newAdmin, overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Step 2 of 2 (registry v2+): the proposed admin accepts the energy type admin role.
   * The SDK's signer must be the address passed to `transferEnergyTypeAdmin`.
   * Safe / multisig owner: the SDK needs an ethers signer, so for a Safe encode the call and
   * send it to the registry proxy from the Safe (Transaction Builder, `value` 0):
   * `new Interface(ENERGY_REGISTRY_ABI).encodeFunctionData("acceptEnergyTypeAdmin", [])`.
   * Emits `EnergyTypeAdminTransferred` and clears the pending proposal.
   *
   * @returns The transaction hash.
   * @throws {ContractRevertError} `UnauthorizedPendingEnergyTypeAdmin` if the signer is not the
   *   pending admin.
   */
  async acceptEnergyTypeAdmin(options?: WriteOptions): Promise<TxResult> {
    const receipt = await sendTx(
      (overrides) => this.ctx.registry.acceptEnergyTypeAdmin(overrides),
      withWriteOptions(this.ctx, options),
    );
    return { txHash: receipt.hash };
  }

  /**
   * Estimates the gas cost of `registerEnergyType`.
   * @param id - The energy type ID.
   * @param name - The energy type name.
   * @returns Estimated gas units as a bigint.
   */
  async estimateRegisterEnergyTypeGas(id: number, name: string): Promise<bigint> {
    try {
      return await this.ctx.registry.registerEnergyType.estimateGas(id, name);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `removeEnergyType`.
   * @param id - The energy type ID.
   * @returns Estimated gas units as a bigint.
   */
  async estimateRemoveEnergyTypeGas(id: number): Promise<bigint> {
    try {
      return await this.ctx.registry.removeEnergyType.estimateGas(id);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /**
   * Estimates the gas cost of `transferEnergyTypeAdmin`.
   * @param newAdmin - The new admin address.
   * @returns Estimated gas units as a bigint.
   * @throws {ConfigurationError} If `newAdmin` is not a valid Ethereum address.
   */
  async estimateTransferEnergyTypeAdminGas(newAdmin: string): Promise<bigint> {
    if (!isAddress(newAdmin)) {
      throw new ConfigurationError("newAdmin must be a valid Ethereum address");
    }
    try {
      return await this.ctx.registry.transferEnergyTypeAdmin.estimateGas(newAdmin);
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }

  /** Estimates the gas cost of `acceptEnergyTypeAdmin` (registry v2+). */
  async estimateAcceptEnergyTypeAdminGas(): Promise<bigint> {
    try {
      return await this.ctx.registry.acceptEnergyTypeAdmin.estimateGas();
    } catch (error) {
      throw decodeContractError(error, this.ctx.registryInterface, this.ctx.resolverInterface);
    }
  }
}
