import { AbiCoder, Interface } from "ethers";
import { ENERGY_REGISTRY_ABI } from "./abi/EnergyRegistry.js";
import { ENERGY_ATTESTATION_RESOLVER_ABI } from "./abi/EnergyAttestationResolver.js";
import { ContractRevertError } from "./errors.js";

const registryInterface = new Interface(ENERGY_REGISTRY_ABI);
const resolverInterface = new Interface(ENERGY_ATTESTATION_RESOLVER_ABI);
const coder = AbiCoder.defaultAbiCoder();
const ERROR_SELECTOR = "0x08c379a0"; // Error(string)
const PANIC_SELECTOR = "0x4e487b71"; // Panic(uint256)

function stringify(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) out[k] = typeof v === "bigint" ? v.toString() : v;
  return out;
}

function tryParse(iface: Interface, data: string) {
  try {
    return iface.parseError(data);
  } catch {
    return null;
  }
}

/**
 * Decodes raw revert data (`0x` + 4-byte selector + ABI-encoded arguments) into the same typed
 * {@link ContractRevertError} the SDK throws from its write methods. Use it for reverts the SDK did
 * not see itself: a Safe transaction simulation, `provider.call` / `eth_call` results, a tracer,
 * or the `data` of a failed receipt.
 *
 * The two standard Solidity errors are decoded first (ethers' own interfaces list them without argument names), then registry errors, then resolver errors:
 * `Error(string)` gives `errorName: "Error"` with `errorArgs: { message }` and `Panic(uint256)`
 * gives `errorName: "Panic"` with `errorArgs: { code }` (decimal string), both `source: "unknown"`.
 * Data that matches nothing (for example an EAS error that is in neither ABI) yields
 * `errorName: "UnknownError"`, `source: "unknown"`, `rawData` set to the input.
 *
 * `source` is the FIRST contract ABI that matched, not proof of which contract reverted: the
 * selectors of `ProjectNotRegistered`, `OwnableUnauthorizedAccount` and `OwnableInvalidOwner` are in
 * both ABIs, and `AccessDenied`, `InvalidLength`, `InsufficientValue` and `NotPayable` come from
 * EAS's `SchemaResolver` base. `matchedSources` lists every ABI that contains the selector.
 *
 * Input must be `0x` followed by an even number of hex digits, at least 4 bytes (a selector).
 * Anything else, including empty data (`"0x"` or `""`) and odd-length hex, throws `TypeError`
 * rather than returning a misleading result.
 *
 * @example
 * ```ts
 * const err = decodeRevertData("0x...");
 * if (err.errorName === ContractErrorCode.WatcherIsSuspended) console.log(err.description);
 * ```
 */
export function decodeRevertData(data: string): ContractRevertError {
  if (typeof data !== "string" || !/^0x(?:[0-9a-fA-F]{2}){4,}$/.test(data)) {
    throw new TypeError(
      "decodeRevertData expects hex revert data with an even number of digits and at least 4 bytes (0x + selector); got empty or malformed data",
    );
  }
  const selector = data.slice(0, 10).toLowerCase();
  if (selector === ERROR_SELECTOR || selector === PANIC_SELECTOR) {
    try {
      const body = `0x${data.slice(10)}`;
      if (selector === ERROR_SELECTOR) {
        const [message] = coder.decode(["string"], body);
        return new ContractRevertError("Error", { message: String(message) }, data, "unknown", []);
      }
      const [code] = coder.decode(["uint256"], body);
      return new ContractRevertError("Panic", { code: String(code) }, data, "unknown", []);
    } catch {
      return new ContractRevertError("UnknownError", {}, data, "unknown", []);
    }
  }
  const reg = tryParse(registryInterface, data);
  const res = tryParse(resolverInterface, data);
  const matchedSources: ("registry" | "resolver")[] = [];
  if (reg) matchedSources.push("registry");
  if (res) matchedSources.push("resolver");
  const first = reg ?? res;
  if (first && matchedSources[0]) {
    return new ContractRevertError(
      first.name,
      stringify(first.args.toObject()),
      data,
      matchedSources[0],
      matchedSources,
    );
  }
  return new ContractRevertError("UnknownError", {}, data, "unknown", []);
}
