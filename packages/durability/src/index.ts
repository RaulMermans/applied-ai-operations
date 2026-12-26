// @aao/durability — AAO's durable execution layer (Sprint 14; see
// docs/architecture/durable-execution.md and ADR-019). Persists Runtime
// truth at safe boundaries, writes operation intent ahead of every executor
// attempt and validated outcomes before every commit, recovers Runs after a
// process restart through the single Runtime loop, and replays an ambiguous
// operation only when trusted recovery/idempotency metadata makes it safe.
// The reference store is local, single-host, single-writer filesystem
// storage. `backend.ts` is the contract for a shared database backend with a
// job queue and leases (ADR-051); no implementation of it lives here. No
// exactly-once claim. External execution is gated by Tool Runtime + host config.

export {
  MAX_RECOVERY_REPLAYS,
  MAX_EXTERNAL_RETRIES,
  RunManifestSchema,
  DurableCheckpointSchema,
  DurableOperationSchema,
  CancellationRecordSchema,
  DURABILITY_FAILURE_CODES,
  DurabilityError,
  durabilityCodeOf,
  checkpointIdFor,
  operationIdFor,
  type RunManifest,
  type DurableCheckpoint,
  type DurableOperation,
  type CancellationRecord,
  type DurabilityFailureCode,
} from "./contracts.js";
export { STORE_VERSION, StoreVersionError, isStoreVersionError, upgradeSteps, wrongStoreVersion } from "./store-version.js";
export { planFingerprint } from "./fingerprint.js";
export type { DurabilityStore } from "./store.js";
export { DurableJobPayloadSchema, jobCode, retryDelayMs, type ApprovalScope, type DurableBackend, type DurableJob, type DurableJobPayload, type DurableJobRequest, type DurableJobState, type DurableTransaction, type JobLease, type JobQueue, type JobSettlement, type RemoteApprovalLedger, type RemoteDeliveryRecord } from "./backend.js";
export { LOCAL_TENANT, MEMBER_ROLES, TenantIdSchema, type ApiKeyRecord, type LoginAttempts, type MemberRole, type TenancyBackend, type TenantDirectory, type TenantMember, type TenantParticipant, type TenantScope } from "./tenancy.js";
export { createFileDurabilityStore, releaseFileStoreLock, upgradeFileStore } from "./file-store.js";
export { executionFromCheckpoint, planRecovery, type RecoveryPlan } from "./recovery.js";
export { createDurableRuntimeHost, type DurableRuntimeHost, type DurableRuntimeHostOptions, type DurableRunResult, type DurableRunView, type ResumeRunRequest, type ExternalRetryAdmission, type ExternalRecoveryAdmission, type DurabilityFailure, type CancellationRequest } from "./host.js";
export { inspectDurableRun, listDurableRuns, inspectApprovalRecord, listDurableApprovals, runCondition, type DurableRunInspection, type DurableApprovalInspection, type ExternalActionInspection } from "./inspection.js";
