/**
 * Registry v2 walkthrough: two-step watcher ownership, suspension, attestation records and event
 * decoding. It sends real transactions, so point it at a TESTNET (Polygon Amoy) with throwaway keys.
 *
 *   OLD_OWNER_KEY   private key of the current watcher owner
 *   NEW_OWNER_KEY   private key of the address that will receive the watcher
 *   REGISTRY_OWNER_KEY  (optional) private key of the registry owner, to try suspension
 *   WATCHER_ID      watcher to hand over
 *   RPC_URL         (optional) JSON-RPC endpoint of the network
 *
 * Imports "../src/index.js" so it type-checks inside this repository; in your own project import
 * from "energy-attestation-sdk" instead.
 */
import {
  ContractErrorCode,
  ContractRevertError,
  EnergySDK,
  Network,
  decodeRegistryEvent,
  getNetworkConfig,
  isMissingFunctionRevert,
} from "../src/index.js";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}`);
  return value;
}

async function sdkFor(privateKey: string): Promise<EnergySDK> {
  return EnergySDK.fromPrivateKey({
    privateKey,
    network: Network.AMOY,
    rpcUrl: process.env["RPC_URL"],
  });
}

async function main(): Promise<void> {
  const watcherId = BigInt(env("WATCHER_ID"));
  const oldOwner = await sdkFor(env("OLD_OWNER_KEY"));
  const newOwner = await sdkFor(env("NEW_OWNER_KEY"));

  // Detect the registry version: isWatcherSuspended exists only on v2.
  try {
    await oldOwner.read.isWatcherSuspended(watcherId);
  } catch (error) {
    // Only a genuine empty revert means v1; RPC failures (rate limit, pruned state) are "unknown".
    if (isMissingFunctionRevert(error)) {
      throw new Error("This registry is still v1: the v2 calls below do not exist yet", {
        cause: error,
      });
    }
    throw error;
  }

  // Step 1: propose. Ownership does not move yet.
  await oldOwner.watchers.transferWatcherOwnership(watcherId, newOwner.address);
  console.log("pending owner:", await oldOwner.read.getPendingWatcherOwner(watcherId));

  // Step 2: the proposed address accepts.
  const accepted = await newOwner.watchers.acceptWatcherOwnership(watcherId);
  console.log("owner is now:", (await newOwner.read.getWatcher(watcherId)).owner);

  // Event decoding: fetch the receipt yourself (provider.getTransactionReceipt) and decode its logs.
  const receipt = await newOwner.provider.getTransactionReceipt(accepted.txHash);
  // Use the registry address you actually configured: `getNetworkConfig` returns only the built-in
  // one, so a `registryAddress` override would need to be used here instead.
  const registryAddress = getNetworkConfig(newOwner.network).registry;
  for (const log of receipt?.logs ?? []) {
    // decodeRegistryEvent does not check the emitter: keep only logs of the registry proxy.
    if (log.address.toLowerCase() !== registryAddress?.toLowerCase()) continue;
    const event = decodeRegistryEvent(log);
    if (event) console.log(event.name, event.args);
  }

  // Suspension needs the REGISTRY owner (sdk.read.getOwner()).
  const registryOwnerKey = process.env["REGISTRY_OWNER_KEY"];
  if (registryOwnerKey) {
    const admin = await sdkFor(registryOwnerKey);
    await admin.watchers.suspendWatcher(watcherId, "example suspension");
    let original: unknown;
    try {
      console.log("suspended:", await admin.read.isWatcherSuspended(watcherId));
      let reverted = false;
      try {
        await newOwner.projects.createProject(watcherId, "blocked while suspended", 1);
      } catch (error) {
        if (
          error instanceof ContractRevertError &&
          error.errorName === ContractErrorCode.WatcherIsSuspended
        ) {
          reverted = true;
          console.log(error.description);
        } else {
          throw error;
        }
      }
      if (!reverted) {
        throw new Error("createProject unexpectedly succeeded for a suspended watcher");
      }
    } catch (error) {
      original = error;
    }
    // Always lift the suspension, even when something above threw, so the example never leaves
    // the watcher suspended. If unsuspending fails too, report that failure but keep the ORIGINAL
    // error as the one that is thrown; unsuspend by hand then (it is the registry owner's call).
    try {
      await admin.watchers.unsuspendWatcher(watcherId);
      console.log("suspended:", await admin.read.isWatcherSuspended(watcherId));
    } catch (unsuspendError) {
      console.error("FAILED to unsuspend watcher", watcherId, unsuspendError);
      original ??= unsuspendError;
    }
    if (original !== undefined) throw original;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
