import { createHash } from "node:crypto";
import { approvalDecisionDigest, describeOutbox, outboxFields, verifyApprovalEdit, type ApprovalFieldChange, type OutboxItem } from "@aao/approval";
import { CASE_WORKSPACE_LIMITS, canonicalJsonStringify, checkCaseArtifact, parseCaseWorkspace, type ApprovalRecord, type AuditEvent, type GovernedExternalActionProposal, type JsonValue } from "@aao/contracts";
import type { DurableCheckpoint, DurableOperation } from "@aao/durability";
import { redactRecord } from "./evidence.js";

/**
 * What Studio shows of the core Workspace and Outbox contract (ADR-054).
 * State is host-written, so every artifact is checked again here. Provenance
 * comes from the durable operation ledger, never from the artifact.
 */
export interface StudioWorkspaceArtifact {
  readonly name: string;
  readonly contentType: string;
  readonly content: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly producer: { nodeId: string; step: number; attempt: number; revision: number; recordedAt: string };
  /** The file repeats a proposal of this Run exactly, so a page that shows the proposal can collapse it. */
  readonly isProposal?: true;
}
export interface StudioWorkspace {
  readonly artifacts: StudioWorkspaceArtifact[];
  /** Artifacts withheld because they failed validation. Names are not echoed: they are untrusted. */
  readonly withheld: { code: string; count: number }[];
}
export interface StudioOutbox extends OutboxItem {
  /** Whether the decision matches the digest in the hash-chained Audit stream. */
  readonly evidence: "pending" | "verified" | "mismatch" | "unavailable";
  /** Where the decision was made, for example `studio` or `remote-link`. */
  readonly channel?: string;
  /** The Approval Node's own policy: whether approval continues the Run without a person. */
  readonly autoResume: boolean;
  /** Who continued the Run after the decision. Taken from Audit, separate from who approved. */
  readonly resumed?: { readonly trigger: string; readonly by: string; readonly at: string };
  /** Person-requested retries of the approved write. */
  readonly retries: { readonly retry: number; readonly by: string; readonly at: string; readonly basis: string }[];
  readonly remote?: { readonly status: "sent" | "failed"; readonly reviewerId: string; readonly attemptedAt: string; readonly expiresAt: string };
}

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");

function repeats(artifact: { content: string; contentType: string }, proposals: ReadonlySet<string>): boolean {
  if (proposals.size === 0 || artifact.contentType !== "application/json") return false;
  try {
    return proposals.has(canonicalJsonStringify(JSON.parse(artifact.content) as JsonValue));
  } catch {
    return false;
  }
}

export function projectWorkspace(checkpoint: DurableCheckpoint | undefined, operations: readonly DurableOperation[], proposals: readonly unknown[] = []): StudioWorkspace | undefined {
  if (!checkpoint) return undefined;
  const workspace = parseCaseWorkspace(checkpoint.executionSnapshot.stateSnapshot.values, checkpoint.runId);
  if (!workspace.ok) return { artifacts: [], withheld: [{ code: workspace.code, count: 1 }] };
  if (!workspace.value) return undefined;

  const revisions = new Map(checkpoint.executionHistory.map((item) => [item.step, item.stateRevisionAfter]));
  const producers = new Map<string, { sha256: string; producer: StudioWorkspaceArtifact["producer"] }>();
  for (const operation of operations) {
    if (operation.outcome?.kind !== "success" || !operation.completedAt) continue;
    const written = parseCaseWorkspace(operation.outcome.statePatch ?? {}, checkpoint.runId);
    const revision = revisions.get(operation.step);
    if (!written.ok || !written.value || revision === undefined) continue;
    for (const [name, value] of Object.entries(written.value.artifacts)) {
      const artifact = checkCaseArtifact(name, value);
      if (!artifact.ok) continue;
      const digest = sha256(artifact.value.content);
      if (producers.get(name)?.sha256 === digest) continue;
      producers.set(name, { sha256: digest, producer: { nodeId: operation.nodeId, step: operation.step, attempt: operation.attempt, revision, recordedAt: operation.completedAt } });
    }
  }

  const artifacts: StudioWorkspaceArtifact[] = [];
  const withheld = new Map<string, number>();
  const withhold = (code: string) => withheld.set(code, (withheld.get(code) ?? 0) + 1);
  const same = new Set(proposals.map((item) => canonicalJsonStringify(item as JsonValue)));
  let total = 0;
  for (const [name, value] of Object.entries(workspace.value.artifacts)) {
    const checked = checkCaseArtifact(name, value);
    if (!checked.ok) { withhold(checked.code); continue; }
    const artifact = checked.value;
    const digest = sha256(artifact.content);
    const source = producers.get(name);
    if (source?.sha256 !== digest) { withhold("WORKSPACE_ARTIFACT_UNATTRIBUTED"); continue; }
    if (artifacts.length === CASE_WORKSPACE_LIMITS.maxArtifacts) { withhold("WORKSPACE_TOO_MANY_ARTIFACTS"); continue; }
    if (total + artifact.byteSize > CASE_WORKSPACE_LIMITS.maxWorkspaceBytes) { withhold("WORKSPACE_TOO_LARGE"); continue; }
    total += artifact.byteSize;
    artifacts.push({ name, ...artifact, sha256: digest, producer: source.producer, ...(repeats(artifact, same) ? { isProposal: true as const } : {}) });
  }
  return { artifacts, withheld: [...withheld].map(([code, count]) => ({ code, count })) };
}

export function projectOutbox(record: ApprovalRecord, subject: GovernedExternalActionProposal, audit: { events: readonly AuditEvent[]; integrity: string }, autoResume = false): StudioOutbox {
  const edit = record.decision?.edit;
  const item = describeOutbox(record, subject as unknown as JsonValue);
  const proposed = redactRecord(item.proposed) as JsonValue;
  const approved = item.approved === undefined ? undefined : redactRecord(item.approved) as JsonValue;
  const decided = record.status === "approved" || record.status === "rejected";
  let evidence: StudioOutbox["evidence"] = decided ? "unavailable" : "pending";
  if (decided) {
    const event = audit.events.find((item) => item.type === "approval.resolved" && (item.payload as { approvalId?: string }).approvalId === record.approvalId);
    if (event) {
      const payload = event.payload as { decision?: string; decisionDigest?: string; requestFingerprint?: string };
      const matches = audit.integrity === "verified"
        && payload.decision === record.status
        && payload.requestFingerprint === record.requestFingerprint
        && payload.decisionDigest === approvalDecisionDigest(record)
        && (edit === undefined || verifyApprovalEdit(record));
      evidence = matches ? "verified" : "mismatch";
    }
  }
  const about = audit.events.filter((item) => (item.payload as { approvalId?: string }).approvalId === record.approvalId);
  const resumed = about.find((item) => item.type === "run.resumed");
  return {
    ...item,
    proposed,
    ...(approved === undefined ? {} : { approved }),
    fields: outboxFields(record.editPolicy, proposed, approved),
    ...(record.decision?.provenance ? { channel: record.decision.provenance.channel } : {}),
    autoResume,
    ...(resumed ? { resumed: { trigger: (resumed.payload as { trigger: string }).trigger, by: resumed.actor.id, at: resumed.occurredAt } } : {}),
    retries: about.filter((item) => item.type === "run.external_retry.requested").map((item) => {
      const { retry, basis } = item.payload as { retry: number; basis: string };
      return { retry, by: item.actor.id, at: item.occurredAt, basis };
    }),
    evidence,
  };
}

/** One human correction that the Audit chain proves, not redacted yet. `corrections/export.ts` makes the evaluation case from it. */
export interface VerifiedCorrection {
  readonly schemaVersion: 1;
  readonly caseId: string;
  readonly workflowId: string;
  readonly workflowVersion: string;
  readonly decision: "edited" | "rejected";
  readonly proposed: unknown;
  readonly expected: unknown;
  readonly changes: readonly ApprovalFieldChange[];
  readonly reason: string | null;
  readonly artifacts: { name: string; sha256: string }[];
}

/**
 * Exports what a reviewer changed or refused, for a later evaluation dataset.
 * Only decisions that match the audit chain qualify. Reviewer identity and
 * artifact content are left out; the payload and reason may be business data.
 */
export function exportCorrection(run: { workflowId: string; workflowVersion: string }, outbox: StudioOutbox, workspace?: StudioWorkspace): VerifiedCorrection | undefined {
  if (outbox.evidence !== "verified") return undefined;
  const edited = outbox.status === "approved" && outbox.changes.length > 0;
  if (!edited && outbox.status !== "rejected") return undefined;
  const material = {
    schemaVersion: 1 as const,
    workflowId: run.workflowId,
    workflowVersion: run.workflowVersion,
    decision: edited ? "edited" as const : "rejected" as const,
    proposed: outbox.proposed,
    expected: edited ? outbox.approved : null,
    changes: outbox.changes,
    reason: outbox.reason ?? null,
    artifacts: (workspace?.artifacts ?? []).map(({ name, sha256 }) => ({ name, sha256 })).sort((left, right) => left.name.localeCompare(right.name)),
  };
  return { ...material, caseId: `correction.${sha256(canonicalJsonStringify(material as unknown as JsonValue)).slice(0, 24)}` };
}
