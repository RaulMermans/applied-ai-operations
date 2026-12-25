import type { ApprovalRecord, ExternalActionRecord, Principal, RunCondition, RunStatus } from "@aao/contracts";
import type { DurableJobState } from "./backend.js";
import { DurabilityError } from "./contracts.js";
import type { DurabilityStore } from "./store.js";

/**
 * Authoritative, terminal-format-independent inspection of one persisted Run.
 * Lifecycle status comes from the latest checkpoint, never from Trace.
 */
export interface DurableRunInspection {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  planFingerprint: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  requester?: Principal;
  hostBindingsFingerprint?: string;
  checkpoint: { checkpointId: string; sequence: number; createdAt: string };
  currentNodeId?: string;
  wait?: { kind: "approval"; approvalId: string; requestFingerprint: string; nodeId: string };
  failure?: { code: string; message: string };
  cancellation?: { requestedAt: string; requestedBy?: Principal; reasonCode?: string };
  operationCount: number;
  /** Studio-ready governed external actions. Absent when the Run has none. */
  externalActions?: readonly ExternalActionInspection[];
}

export interface ExternalActionInspection {
  toolExecutionId: string;
  toolRef: { id: string; version: string };
  operation: string;
  target: { system: string; resourceType: string; resourceId: string };
  approvalId: string;
  approvalRequestFingerprint: string;
  intentStatus: ExternalActionRecord["intentStatus"];
  providerInvocationState: ExternalActionRecord["providerInvocationState"];
  outcome?: ExternalActionRecord["outcome"];
  recoveryStatus?: ExternalActionRecord["recoveryStatus"];
  failureReason?: string;
}

export interface DurableApprovalInspection {
  approvalId: string;
  runId: string;
  nodeId: string;
  status: ApprovalRecord["status"];
  requestFingerprint: string;
  requestedBy: Principal;
  requiredApproverRoleIds: readonly string[];
  permissionClasses: readonly string[];
  allowSelfApproval: boolean;
  requestedAt: string;
  resolvedBy?: Principal;
  resolvedAt?: string;
  /** The channel the decision came through, when the host recorded it. */
  channel?: string;
}

export async function inspectDurableRun(store: DurabilityStore, runId: string): Promise<DurableRunInspection | undefined> {
  const manifest = await store.getRun(runId);
  if (!manifest) return undefined;
  const checkpoint = await store.getLatestCheckpoint(runId);
  if (!checkpoint) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
  const operations = await store.getOperationsForRun(runId);
  const cancellation = await store.getCancellation(runId);
  const externalActions = store.listExternalActions ? await store.listExternalActions(runId) : [];
  const snapshot = checkpoint.executionSnapshot;
  const wait = snapshot.wait;
  return {
    runId: manifest.runId,
    workflowId: manifest.workflowId,
    workflowVersion: manifest.workflowVersion,
    planFingerprint: manifest.planFingerprint,
    status: snapshot.run.status,
    createdAt: manifest.createdAt,
    updatedAt: snapshot.run.updatedAt,
    ...(manifest.requester ? { requester: manifest.requester } : {}),
    ...(manifest.hostBindingsFingerprint ? { hostBindingsFingerprint: manifest.hostBindingsFingerprint } : {}),
    checkpoint: { checkpointId: checkpoint.checkpointId, sequence: checkpoint.sequence, createdAt: checkpoint.createdAt },
    ...(snapshot.run.currentNodeId ? { currentNodeId: snapshot.run.currentNodeId } : {}),
    ...(wait?.kind === "approval" ? { wait: { kind: "approval", approvalId: wait.referenceId, requestFingerprint: wait.requestFingerprint, nodeId: wait.nodeId } } : {}),
    ...(checkpoint.failure ? { failure: { code: checkpoint.failure.code, message: checkpoint.failure.message } } : {}),
    ...(cancellation ? { cancellation: { requestedAt: cancellation.requestedAt, ...(cancellation.requestedBy ? { requestedBy: cancellation.requestedBy } : {}), ...(cancellation.reasonCode ? { reasonCode: cancellation.reasonCode } : {}) } } : {}),
    operationCount: operations.length,
    ...(externalActions.length > 0 ? { externalActions: externalActions.map(inspectExternalAction) } : {}),
  };
}

function inspectExternalAction(record: ExternalActionRecord): ExternalActionInspection {
  return {
    toolExecutionId: record.toolExecutionId,
    toolRef: record.proposal.toolRef,
    operation: record.proposal.operation,
    target: record.proposal.target,
    approvalId: record.approvalId,
    approvalRequestFingerprint: record.approvalRequestFingerprint,
    intentStatus: record.intentStatus,
    providerInvocationState: record.providerInvocationState,
    ...(record.outcome ? { outcome: record.outcome } : {}),
    ...(record.recoveryStatus ? { recoveryStatus: record.recoveryStatus } : {}),
    ...(record.failureReason ? { failureReason: record.failureReason } : {}),
  };
}

export async function listDurableRuns(store: DurabilityStore): Promise<DurableRunInspection[]> {
  const ids = await store.listRunIds();
  const views: DurableRunInspection[] = [];
  for (const runId of ids) {
    const view = await inspectDurableRun(store, runId);
    if (view) views.push(view);
  }
  return views;
}

export function inspectApprovalRecord(record: ApprovalRecord): DurableApprovalInspection {
  return {
    approvalId: record.approvalId,
    runId: record.runId,
    nodeId: record.nodeId,
    status: record.status,
    requestFingerprint: record.requestFingerprint,
    requestedBy: record.requestedBy,
    requiredApproverRoleIds: record.requiredApproverRoleIds,
    permissionClasses: record.permissionClasses,
    allowSelfApproval: record.allowSelfApproval,
    requestedAt: record.requestedAt,
    ...(record.resolvedBy ? { resolvedBy: record.resolvedBy } : {}),
    ...(record.resolvedAt ? { resolvedAt: record.resolvedAt } : {}),
    ...(record.decision?.provenance ? { channel: record.decision.provenance.channel } : {}),
  };
}

export function listDurableApprovals(store: DurabilityStore): DurableApprovalInspection[] {
  const records = store.approvals.list?.() ?? [];
  return records.map(inspectApprovalRecord);
}

/**
 * Names what the status of a Run cannot say. A Run in a file store has no job
 * record, so nothing proves that its write was cut, and no condition is claimed.
 */
export function runCondition(run: Pick<DurableRunInspection, "status" | "externalActions">, job: { readonly state: DurableJobState } | undefined): RunCondition | undefined {
  const unconfirmed = run.externalActions?.some((action) => action.outcome?.status !== "confirmed") === true;
  return run.status === "RUNNING" && job?.state === "parked" && unconfirmed ? "interrupted_write" : undefined;
}
