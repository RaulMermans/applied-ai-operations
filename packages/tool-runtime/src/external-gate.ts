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
  prior?: ExternalActionRecord;
  persistIntent: (proposal: GovernedExternalActionProposal, approval: ApprovalRecord) => Promise<void>;
  persistOutcome: (input: {
    proposal: GovernedExternalActionProposal;
    approval: ApprovalRecord;
    outcome: "confirmed" | "unknown" | "provider_rejected" | "blocked";
    evidence?: Record<string, JsonValue>;
    failureReason?: string;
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

export function matchingApprovedRecord(params: {
  runId: string;
  revision: number;
  proposal: GovernedExternalActionProposal;
  toolRef: ToolRef;
  approvals: readonly ApprovalRecord[];
}): ApprovalRecord | undefined {
  const matches = params.approvals.filter((record) => {
    if (record.runId !== params.runId || record.status !== "approved") return false;
    if (!record.permissionClasses.includes("external_side_effect")) return false;
    if (params.proposal.toolRef.id !== params.toolRef.id || params.proposal.toolRef.version !== params.toolRef.version) return false;
    const ceiling = Math.min(params.revision, MAX_APPROVAL_REVISION_PROBE);
    for (let revision = 0; revision <= ceiling; revision += 1) {
      if (fingerprintApprovalSubject(params.runId, record.nodeId, revision, params.proposal) === record.requestFingerprint) return true;
    }
    return false;
  });
  return matches.length === 1 ? matches[0] : undefined;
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

