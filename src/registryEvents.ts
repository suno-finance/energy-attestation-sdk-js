import { Interface } from "ethers";
import { ENERGY_REGISTRY_ABI } from "./abi/EnergyRegistry.js";

const registryEventInterface = new Interface(ENERGY_REGISTRY_ABI);

/** A raw EVM log: what `receipt.logs[i]`, `provider.getLogs()` and subgraph-less indexers give you. */
export interface RawLog {
  topics: readonly string[];
  data: string;
}

/** A registry event decoded by {@link decodeRegistryEvent}. `args` keeps bigints as `bigint`. */
export interface DecodedRegistryEvent {
  /** Event name, e.g. `"WatcherSuspended"`. */
  name: string;
  /** Arguments by name, e.g. `{ watcherId: 3n, reason: "..." }`. */
  args: Record<string, unknown>;
}

/** Registry v2 events (the six added by the upgrade), with their decoded argument types. */
export interface RegistryV2Events {
  WatcherSuspended: { watcherId: bigint; reason: string };
  WatcherUnsuspended: { watcherId: bigint };
  /** Step 1 of a watcher ownership transfer. `WatcherOwnershipTransferred` fires on accept. */
  WatcherOwnershipTransferStarted: {
    watcherId: bigint;
    currentOwner: string;
    pendingOwner: string;
  };
  /** Step 1 of an energy type admin transfer. `EnergyTypeAdminTransferred` fires on accept. */
  EnergyTypeAdminTransferStarted: { currentAdmin: string; pendingAdmin: string };
  /** Step 1 of a project transfer. `ProjectTransferred` fires on accept; nothing moves yet. */
  ProjectTransferProposed: {
    projectId: bigint;
    fromWatcherId: bigint;
    toWatcherId: bigint;
    proposer: string;
  };
  /** A pending project transfer was withdrawn by the source watcher owner. */
  ProjectTransferCancelled: { projectId: bigint; fromWatcherId: bigint; toWatcherId: bigint };
}

/**
 * Decodes one registry event log (any event in the registry ABI, v1 and v2) by its topic0.
 * Returns `null` when the log is not a registry event (wrong topic0 or malformed data), so it
 * is safe to run over every log of a receipt or of an `eth_getLogs` result.
 *
 * Only pass logs emitted by the registry proxy: events of other contracts can share a name.
 *
 * @example
 * ```ts
 * const ev = decodeRegistryEvent(log);
 * if (ev?.name === "WatcherSuspended") {
 *   const { watcherId, reason } = ev.args as unknown as RegistryV2Events["WatcherSuspended"];
 * }
 * ```
 */
export function decodeRegistryEvent(log: RawLog): DecodedRegistryEvent | null {
  try {
    const parsed = registryEventInterface.parseLog({ topics: [...log.topics], data: log.data });
    if (!parsed) return null;
    return { name: parsed.name, args: parsed.args.toObject() };
  } catch {
    return null;
  }
}
