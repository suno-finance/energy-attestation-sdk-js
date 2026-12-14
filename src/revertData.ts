import { Interface } from "ethers";
import { ENERGY_REGISTRY_ABI } from "./abi/EnergyRegistry.js";
import { ENERGY_ATTESTATION_RESOLVER_ABI } from "./abi/EnergyAttestationResolver.js";
import { decodeContractError, TransactionError } from "./errors.js";
import type { ContractRevertError } from "./errors.js";

const registryInterface = new Interface(ENERGY_REGISTRY_ABI);
const resolverInterface = new Interface(ENERGY_ATTESTATION_RESOLVER_ABI);

/**
 * Decodes raw revert data (`0x` + 4-byte selector + ABI-encoded arguments) into the same typed
 * {@link ContractRevertError} the SDK throws from its write methods. Use it for reverts the SDK did
 * not see itself: a Safe transaction simulation, `provider.call` / `eth_call` results, a tracer,
 * or the `data` of a failed receipt.
 *
 * Registry errors are tried first, then resolver errors. Data that matches neither (for example an
 * EAS or OpenZeppelin error that is not in either ABI) yields `errorName: "UnknownError"` with
 * `source: "unknown"` and `rawData` set to the input. Empty data (`"0x"` or `""`) is not a decodable
 * revert; it throws `TypeError` rather than returning a misleading result.
 *
 * @example
 * ```ts
 * const err = decodeRevertData("0x...");
 * if (err.errorName === ContractErrorCode.WatcherIsSuspended) console.log(err.description);
 * ```
 */
export function decodeRevertData(data: string): ContractRevertError {
  if (typeof data !== "string" || !/^0x[0-9a-fA-F]{8,}$/.test(data)) {
    throw new TypeError(
      "decodeRevertData expects hex revert data of at least 4 bytes (0x + selector); got empty or malformed data",
    );
  }
  const result = decodeContractError({ data }, registryInterface, resolverInterface);
  /* v8 ignore next */
  if (result instanceof TransactionError) throw new TypeError("revert data could not be decoded");
  return result;
}
