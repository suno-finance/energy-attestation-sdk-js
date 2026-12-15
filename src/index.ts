export { EnergySDK } from "./EnergySDK.js";
export {
  EnergyQuery,
  isMissingFunctionRevert,
  isSubgraphMissingSuspensionFields,
} from "./EnergyQuery.js";

export type {
  PrivateKeySDKConfig,
  SignerSDKConfig,
  EnergySDKConfig,
  AttestParams,
  OverwriteAttestParams,
  AttestResult,
  AttestationData,
  BatchAttestResult,
  ZeroPeriodParams,
  TxResult,
  CreateWatcherResult,
  CreateProjectResult,
  Watcher,
  Project,
  AttestationRecord,
  ProjectContext,
  PendingProjectTransfer,
  TxFeeConfig,
  WriteOptions,
  ProjectStats,
  WatcherStats,
} from "./types.js";

export { Network, Interval, EnergyType } from "./types.js";

export {
  EnergySDKError,
  ConfigurationError,
  ContractRevertError,
  TransactionError,
  ReceiptTimeoutError,
  ContractErrorCode,
  SubgraphSuspensionFieldsMissingError,
  describeContractError,
} from "./errors.js";
export type { ContractErrorCode as ContractErrorCodeType } from "./errors.js";

export { ENERGY_REGISTRY_ABI } from "./abi/EnergyRegistry.js";
export { ENERGY_ATTESTATION_RESOLVER_ABI } from "./abi/EnergyAttestationResolver.js";
export { decodeRevertData } from "./revertData.js";
export { decodeRegistryEvent } from "./registryEvents.js";
export type { RawLog, DecodedRegistryEvent, RegistryV2Events } from "./registryEvents.js";

export {
  encodeAttestationData,
  decodeAttestationData,
  computeToTimestamp,
  sumReadings,
} from "./encoding.js";

export {
  DAILY_SNAPSHOT_TIME_ZONE,
  isActiveAttestation,
  filterActiveAttestations,
  readingStartTimestamp,
  timestampToUtcDate,
  timestampToDate,
  localDayStart,
  aggregateReadingsByDay,
  evaluateProjectIntegrity,
  integrityAlerts,
} from "./analytics.js";
export type {
  ReadingsAttestation,
  DailyEnergy,
  UnresolvedReason,
  UnresolvedAttestation,
  AggregateReadingsOptions,
  AggregateReadingsInput,
  AggregateReadingsResult,
  OnChainTotalsReader,
  IntegrityIssueCode,
  IntegrityIssue,
  ProjectIntegrityReport,
  ProjectIntegrityInput,
} from "./analytics.js";

export { ATTESTATION_SCHEMA, ENERGY_TYPE_NAMES, DEFAULT_ZERO_PERIOD_METHOD } from "./constants.js";

export { getNetworkConfig, CHAIN_IDS } from "./networks.js";
export type { NetworkConfig } from "./networks.js";

export type {
  EnergyQueryConfig,
  SubgraphProtocol,
  SubgraphEnergyType,
  SubgraphWatcher,
  SubgraphWatcherDetail,
  SubgraphProjectSummary,
  SubgraphWatcherAttesterSummary,
  SubgraphOwnershipTransferSummary,
  SubgraphProject,
  SubgraphProjectPendingTransfer,
  SubgraphEnergyAttestation,
  SubgraphDailySnapshot,
  SubgraphProjectAttester,
  SubgraphWatcherAttester,
  SubgraphWatcherOwnershipTransfer,
  SubgraphWatcherSuspensionEpisode,
  SubgraphWatcherSuspension,
  WatcherFilters,
  ProjectFilters,
  AttestationFilters,
  DailySnapshotFilters,
  AttesterFilters,
  PageResult,
} from "./query-types.js";
