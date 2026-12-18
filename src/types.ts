import type { AbstractSigner, Contract, Interface, Provider } from "ethers";

export enum Network {
  POLYGON = "polygon",
  AMOY = "amoy",
  CELO = "celo",
}

/** Common reading interval presets, expressed in minutes. */
export enum Interval {
  Hourly = 60,
  FourHours = 240,
  EightHours = 480,
  TwelveHours = 720,
  Daily = 1440,
  Weekly = 10080,
  Biweekly = 20160,
  FourWeeks = 40320,
}

export enum EnergyType {
  CONSUMER = 0,
  SOLAR_PV = 1,
  WIND_ONSHORE = 2,
  WIND_OFFSHORE = 3,
  HYDRO = 4,
  BIOMASS = 5,
  GEOTHERMAL = 6,
  OCEAN_TIDAL = 7,
  NUCLEAR = 8,
  NATURAL_GAS = 9,
  COAL = 10,
  OIL = 11,
  STORAGE_DISCHARGE = 12,
  HYDROGEN_FUEL_CELL = 13,
}

/** Config for private-key initialization (scripts, IoT devices, backends). */
export interface PrivateKeySDKConfig {
  /** Hex-encoded private key (with or without 0x prefix) */
  privateKey: string;
  /** Target network — determines default addresses and RPC */
  network: Network;
  /** JSON-RPC endpoint URL. Defaults to the network's public RPC if omitted. */
  rpcUrl?: string;
  /** EnergyRegistry contract address. Auto-resolved for officially supported networks. */
  registryAddress?: string;
  /** EAS schema UID (bytes32). Auto-resolved for officially supported networks. */
  schemaUID?: string;
  /** EAS core contract address. Auto-resolved for all networks with EAS deployed. */
  easAddress?: string;
  /** Optional transaction fee policy overrides for write calls. */
  tx?: TxFeeConfig;
}

/** Config for signer-based initialization (browser wallets, multisigs). */
export interface SignerSDKConfig {
  /** An ethers AbstractSigner with an attached provider (e.g. from BrowserProvider.getSigner()). */
  signer: AbstractSigner;
  /** Target network — determines default addresses and RPC */
  network: Network;
  /** EnergyRegistry contract address. Auto-resolved for officially supported networks. */
  registryAddress?: string;
  /** EAS schema UID (bytes32). Auto-resolved for officially supported networks. */
  schemaUID?: string;
  /** EAS core contract address. Auto-resolved for all networks with EAS deployed. */
  easAddress?: string;
  /** Optional transaction fee policy overrides for write calls. */
  tx?: TxFeeConfig;
}

/** @deprecated Use {@link PrivateKeySDKConfig} instead. */
export type EnergySDKConfig = PrivateKeySDKConfig;

export interface AttestParams {
  projectId: number;
  readings: bigint[];
  /** Minutes between readings. Accepts a plain number or an {@link Interval} enum value. */
  readingIntervalMinutes: Interval | number;
  fromTimestamp: number | bigint;
  method: string;
  metadataURI?: string;
}

export interface AttestationData {
  projectId: bigint;
  readingCount: number;
  readingIntervalMinutes: number;
  readings: bigint[];
  fromTimestamp: bigint;
  method: string;
  metadataURI: string;
}

export interface OverwriteAttestParams extends AttestParams {
  refUID: string;
}

export interface ZeroPeriodParams {
  projectId: number;
  interval: Interval;
  method?: string;
  metadataURI?: string;
}

export interface TxResult {
  txHash: string;
}

export interface CreateWatcherResult {
  watcherId: bigint;
  name: string;
  txHash: string;
}

export interface CreateProjectResult {
  projectId: bigint;
  name: string;
  energyType: number;
  txHash: string;
}

export interface AttestResult {
  uid: string;
  txHash: string;
}

export interface BatchAttestResult {
  uids: string[];
  txHash: string;
}

export interface Watcher {
  owner: string;
  registered: boolean;
  name: string;
}

export interface Project {
  watcherId: bigint;
  registered: boolean;
  energyType: number;
  name: string;
}

/** Registry v2 per-attestation record, see `sdk.read.getAttestationRecord`. */
export interface AttestationRecord {
  /** Exclusive end of the attested period (Unix seconds, UTC). `0n` when there is no record. */
  toTimestamp: bigint;
  /** Total energy of the attestation in Wh (sum of its readings). `0n` when there is no record. */
  energyWh: bigint;
  /** `true` when the registry holds a record (v2 attestation); `false` for unknown or pre-v2 UIDs. */
  exists: boolean;
}

/** Registry v2 project lookup, see `sdk.read.getProjectContext`. */
export interface ProjectContext {
  registered: boolean;
  watcherId: bigint;
  /** 0 = consumer; 1-255 = generator of that energy type. */
  energyType: number;
}

/**
 * Registry v2 pending project transfer, see `sdk.read.getPendingProjectTransfer`.
 * All zero (`0n`, `0n`, zero address) when no proposal is pending.
 */
export interface PendingProjectTransfer {
  /** Target watcher proposed by `proposeProjectTransfer`. */
  toWatcherId: bigint;
  /** Source watcher the proposal was made from. */
  fromWatcherId: bigint;
  /** Address that proposed (the source watcher's owner at the time). */
  proposer: string;
}

export interface ProjectStats {
  project: Project;
  totalGenerated: bigint;
  totalConsumed: bigint;
  lastTimestamp: bigint;
  metadataURI: string;
}

export interface WatcherStats {
  watcher: Watcher;
  totalGenerated: bigint;
  totalConsumed: bigint;
}

export interface SDKContext {
  registry: Contract;
  eas: Contract;
  schemaUID: string;
  registryInterface: Interface;
  resolverInterface: Interface;
  signer: AbstractSigner;
  provider: Provider;
  tx: ResolvedTxConfig;
  gasStrategy: "eip1559" | "legacy";
}

export interface TxFeeConfig {
  /** Minimum EIP-1559 priority fee in gwei that SDK will enforce. */
  minPriorityFeeGwei?: number;
  /** Multiplier applied to provider maxFeePerGas (or gasPrice fallback). */
  maxFeeMultiplier?: number;
  /** Number of times to retry a failed transaction (default: 0). */
  retryCount?: number;
  /** Delay in ms between retries, doubles on each attempt (default: 1000). */
  retryDelayMs?: number;
  /**
   * Called with the transaction hash as soon as the node accepts each transaction, before the
   * SDK waits for its receipt. Store it so you can look the transaction up if the wait fails.
   * Called once per broadcast: twice for `overwriteAttestation` (replacement, then revoke) and
   * once per attempt with `retryCount > 0`. Not awaited; anything it throws (or rejects with) is
   * ignored, so it cannot break the write. Default: none.
   */
  onTransactionSent?: (txHash: string) => void;
  /**
   * Maximum time in ms to wait for each receipt. When it elapses the write throws a
   * `TransactionError` with the transaction's `txHash`; the transaction may still be mined, so
   * check it before sending again. A receipt timeout is never retried. Must be an integer from
   * 1 to 2147483647 (2^31 - 1, the `setTimeout` maximum). Default: none (wait without limit).
   */
  receiptTimeoutMs?: number;
}

/**
 * Per-call overrides for a write method (its last, optional argument). Each field set here
 * replaces the SDK-level `tx` value of the same name for that call only; a field left
 * `undefined` keeps the SDK-level value. Same rules as in {@link TxFeeConfig}: the hook is called
 * once per broadcast and anything it throws is ignored; `receiptTimeoutMs` must be an integer from
 * 1 to 2147483647 (else the call throws `ConfigurationError` before sending anything) and a
 * receipt timeout is never retried. Gas estimates (`estimate*Gas`) take no options.
 */
export interface WriteOptions {
  /** Called with each transaction hash of this call (twice for `overwriteAttestation`). */
  onTransactionSent?: (txHash: string) => void;
  /** Bound on each receipt wait of this call, in ms. */
  receiptTimeoutMs?: number;
}

/** The SDK's resolved write policy: fee and retry fields filled with defaults, hooks optional. */
export type ResolvedTxConfig = Required<
  Omit<TxFeeConfig, "onTransactionSent" | "receiptTimeoutMs">
> &
  Pick<TxFeeConfig, "onTransactionSent" | "receiptTimeoutMs">;
