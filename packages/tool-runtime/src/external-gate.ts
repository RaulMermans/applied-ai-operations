import { createHash } from "node:crypto";
import {
  canonicalJsonStringify,
  parseGovernedExternalActionProposal,
  type ApprovalRecord,
  type ExternalActionRecord,
  type GovernedExternalActionProposal,
  type JsonValue,
  type PermissionClass,
  type Principal,
} from "@aao/contracts";
import { isJsonSafe } from "@aao/runtime";
import type { ToolRef } from "./types.js";
import type { ToolBinding } from "./registry.js";

const MAX_APPROVAL_REVISION_PROBE = 10_000;

export interface ExternalExecutionAdmission {
  enabled: true;
  durable: true;
  cancelled: boolean;
  recoveryPermitsExecution: boolean;
  eligibleTool: true;
  runId: string;
  workflowId: string;
  workflowVersion: string;
  stateRevision: number;
  requestingPrincipal: Principal;
  approvals: readonly ApprovalRecord[];
  /** Every journaled external action for this Run. Used to bind an Approval to one logical operation. */
  runExternalActions: readonly ExternalActionRecord[];
  prior?: ExternalActionRecord;
  persistIntent: (proposal: GovernedExternalActionProposal, approval: ApprovalRecord) => Promise<void>;
  /**
   * Marks the provider invocation as `called` before the handler runs so a
   * crash after the HTTP call cannot be mistaken for a never-invoked intent.
   */
  persistInvocation: (proposal: GovernedExternalActionProposal, approval: ApprovalRecord) => Promise<void>;
  persistOutcome: (input: {
    proposal: GovernedExternalActionProposal;
    approval: ApprovalRecord;
    outcome: "confirmed" | "unknown" | "provider_rejected" | "blocked";
    evidence?: Record<string, JsonValue>;
    failureReason?: string;
    /** Only with `provider_rejected`: how long the provider asked to wait. */
    retryAfterMs?: number;
    recoveryStatus?: "not_needed" | "reused_result" | "reconciled" | "unresolved";
    invocationState: "not_called" | "called" | "reconciled";
  }) => Promise<void>;
}

export function requiresExternalGate(permissionClasses: readonly PermissionClass[]): boolean {
  return permissionClasses.includes("external_side_effect");
}

export function blockedUnsupportedClasses(permissionClasses: readonly PermissionClass[]): PermissionClass[] {
  return permissionClasses.filter((permissionClass) => permissionClass === "destructive" || permissionClass === "sensitive_data");
}

export function externalSupportAllowed(permissionClasses: readonly PermissionClass[], admission: ExternalExecutionAdmission | undefined): PermissionClass[] {
  const blocked = blockedUnsupportedClasses(permissionClasses);
  if (permissionClasses.includes("external_side_effect")) {
    const admitted = admission?.enabled === true && admission.durable === true && admission.eligibleTool === true;
    if (!admitted) blocked.push("external_side_effect");
  }
  return [...new Set(blocked)];
}

/** Identical material to `@aao/approval` `fingerprintApprovalSubject`. */
export function fingerprintApprovalSubject(runId: string, nodeId: string, revision: number, subject: JsonValue): string {
  return createHash("sha256").update(canonicalJsonStringify({ runId, nodeId, revision, subject })).digest("hex");
}

/**
 * An Approval authorizes one logical Tool operation (`toolExecutionId`).
 * Identical proposals on a different Tool node cannot consume the same Approval.
 */
export function matchingApprovedRecord(params: {
  runId: string;
  revision: number;
  proposal: GovernedExternalActionProposal;
  toolRef: ToolRef;
  toolExecutionId: string;
  approvals: readonly ApprovalRecord[];
  runExternalActions?: readonly ExternalActionRecord[];
}): ApprovalRecord | undefined {
  const matches = params.approvals.filter((record) => {
    if (record.runId !== params.runId || record.status !== "approved") return false;
    if (!record.permissionClasses.includes("external_side_effect")) return false;
    if (params.proposal.toolRef.id !== params.toolRef.id || params.proposal.toolRef.version !== params.toolRef.version) return false;
    // An edited approval authorizes only the edited subject. The original proposal must never match.
    const authorizedFingerprint = record.decision?.edit?.approvedFingerprint ?? record.requestFingerprint;
    const ceiling = Math.min(params.revision, MAX_APPROVAL_REVISION_PROBE);
    for (let revision = 0; revision <= ceiling; revision += 1) {
      if (fingerprintApprovalSubject(params.runId, record.nodeId, revision, params.proposal) === authorizedFingerprint) return true;
    }
    return false;
  });
  if (matches.length !== 1) return undefined;
  const approval = matches[0]!;
  const boundElsewhere = (params.runExternalActions ?? []).some(
    (record) => record.approvalId === approval.approvalId && record.toolExecutionId !== params.toolExecutionId,
  );
  return boundElsewhere ? undefined : approval;
}

export function isOpenExternalPrior(prior: ExternalActionRecord | undefined): boolean {
  if (prior === undefined) return false;
  const status = prior.outcome?.status;
  if (status === "unknown" || status === "effect_unconfirmed") return true;
  if (prior.providerInvocationState === "called" && status !== "confirmed" && status !== "provider_rejected") return true;
  return false;
}

/**
 * Confirmation evidence must be the handler's own schema-valid object and must
 * explicitly assert `verified: true`. The host never invents that flag.
 */
export function isExternalConfirmationEvidence(value: unknown): value is Record<string, JsonValue> {
  if (!isJsonSafe(value) || value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return value.verified === true;
}

export function assertRegisteredExternalBinding(binding: ToolBinding, proposal: GovernedExternalActionProposal): string | undefined {
  const meta = binding.external;
  if (meta === undefined) return "TOOL_EXTERNAL_PROVIDER_BINDING_INVALID";
  if (meta.operation !== proposal.operation || meta.targetSystem !== proposal.target.system) return "TOOL_EXTERNAL_PROVIDER_BINDING_INVALID";
  if (meta.providerIdempotency !== proposal.providerIdempotency) return "TOOL_EXTERNAL_PROVIDER_BINDING_INVALID";
  return undefined;
}

export function parseProposal(input: unknown): GovernedExternalActionProposal | undefined {
  if (!isJsonSafe(input)) return undefined;
  return parseGovernedExternalActionProposal(input);
}
