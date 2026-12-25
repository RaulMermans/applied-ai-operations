import { createHash } from "node:crypto";
import { z } from "zod";
import { approvalDecisionDigest, approvalFieldChanges, editableApprovalFields, verifyApprovalEdit, type ApprovalEditableField, type ApprovalFieldChange } from "@aao/approval";
import { canonicalJsonStringify, type ApprovalRecord, type AuditEvent, type GovernedExternalActionProposal, type JsonValue } from "@aao/contracts";
import type { DurableCheckpoint, DurableOperation } from "@aao/durability";
import { redactRecord } from "./evidence.js";
import { outboxFields, type StudioOutboxField } from "./outbox-fields.js";

/**
 * Read side of the Case Workspace and Outbox prototype (Sprint 41). State is
 * host-written, so every artifact is validated again here before it is shown.
 * Provenance comes from the durable operation ledger, never from the artifact.
 */
const ARTIFACT_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(md|json)$/;
const MAX_ARTIFACTS = 8;
/** The type follows from the name. A Workflow chooses its own file names, and only these two types exist. */
const contentTypeOf = (name: string) => {
  const extension = ARTIFACT_NAME.exec(name)?.[1];
  return extension === undefined ? undefined : extension === "md" ? "text/markdown" : "application/json";
};
const MAX_ARTIFACT_BYTES = 32 * 1024;
const MAX_WORKSPACE_BYTES = 96 * 1024;

const WorkspaceStateSchema = z.object({ schemaVersion: z.literal(1), runId: z.string(), artifacts: z.record(z.string(), z.unknown()) }).strict();
const ArtifactSchema = z.object({ schemaVersion: z.literal(1), name: z.string(), contentType: z.string(), content: z.string() }).strict();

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
export interface StudioOutbox {
  readonly approvalId: string;
  readonly status: ApprovalRecord["status"];
  readonly proposed: unknown;
  /** What may execute. Absent until a human approves. */
  readonly approved?: unknown;
  readonly changes: ApprovalFieldChange[];
  /** Fields a reviewer can still correct. Empty once decided. */
  readonly editable: ApprovalEditableField[];
  /** Every field the Workflow lets a reviewer decide on, with its old, proposed, and approved value. */
  readonly fields?: StudioOutboxField[];
  readonly reason?: string;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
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

function checkArtifact(name: string, raw: unknown): { content: string; contentType: string; byteSize: number } | string {
  const contentType = contentTypeOf(name);
  if (contentType === undefined) return "WORKSPACE_ARTIFACT_NAME_INVALID";
  const parsed = ArtifactSchema.safeParse(raw);
  if (!parsed.success || parsed.data.name !== name || parsed.data.contentType !== contentType) return "WORKSPACE_ARTIFACT_INVALID";
  const byteSize = Buffer.byteLength(parsed.data.content);
  if (byteSize > MAX_ARTIFACT_BYTES) return "WORKSPACE_ARTIFACT_TOO_LARGE";
  return { content: parsed.data.content, contentType, byteSize };
}

function repeats(artifact: { content: string; contentType: string }, proposals: ReadonlySet<string>): boolean {
  if (proposals.size === 0 || artifact.contentType !== "application/json") return false;
  try {
    return proposals.has(canonicalJsonStringify(JSON.parse(artifact.content) as JsonValue));
  } catch {
    return false;
  }
}

export function projectWorkspace(checkpoint: DurableCheckpoint | undefined, operations: readonly DurableOperation[], proposals: readonly unknown[] = []): StudioWorkspace | undefined {
  const raw = checkpoint?.executionSnapshot.stateSnapshot.values.workspace;
  if (!checkpoint || raw === undefined) return undefined;
  const refused = (code: string): StudioWorkspace => ({ artifacts: [], withheld: [{ code, count: 1 }] });
  const workspace = WorkspaceStateSchema.safeParse(raw);
  if (!workspace.success) return refused("WORKSPACE_INVALID");
  if (workspace.data.runId !== checkpoint.runId) return refused("WORKSPACE_CROSS_RUN_REFUSED");

  const revisions = new Map(checkpoint.executionHistory.map((item) => [item.step, item.stateRevisionAfter]));
  const producers = new Map<string, { sha256: string; producer: StudioWorkspaceArtifact["producer"] }>();
  for (const operation of operations) {
    if (operation.outcome?.kind !== "success" || !operation.completedAt) continue;
    const written = WorkspaceStateSchema.safeParse(operation.outcome.statePatch?.workspace);
    const revision = revisions.get(operation.step);
    if (!written.success || revision === undefined) continue;
    for (const [name, value] of Object.entries(written.data.artifacts)) {
      const artifact = checkArtifact(name, value);
      if (typeof artifact === "string") continue;
      const digest = sha256(artifact.content);
      if (producers.get(name)?.sha256 === digest) continue;
      producers.set(name, { sha256: digest, producer: { nodeId: operation.nodeId, step: operation.step, attempt: operation.attempt, revision, recordedAt: operation.completedAt } });
    }
  }

  const artifacts: StudioWorkspaceArtifact[] = [];
  const withheld = new Map<string, number>();
  const withhold = (code: string) => withheld.set(code, (withheld.get(code) ?? 0) + 1);
  const same = new Set(proposals.map((item) => canonicalJsonStringify(item as JsonValue)));
  let total = 0;
  for (const [name, value] of Object.entries(workspace.data.artifacts)) {
    const artifact = checkArtifact(name, value);
    if (typeof artifact === "string") { withhold(artifact); continue; }
    const digest = sha256(artifact.content);
    const source = producers.get(name);
    if (source?.sha256 !== digest) { withhold("WORKSPACE_ARTIFACT_UNATTRIBUTED"); continue; }
    if (artifacts.length === MAX_ARTIFACTS) { withhold("WORKSPACE_TOO_MANY_ARTIFACTS"); continue; }
    if (total + artifact.byteSize > MAX_WORKSPACE_BYTES) { withhold("WORKSPACE_TOO_LARGE"); continue; }
    total += artifact.byteSize;
    artifacts.push({ name, ...artifact, sha256: digest, producer: source.producer, ...(repeats(artifact, same) ? { isProposal: true as const } : {}) });
  }
  return { artifacts, withheld: [...withheld].map(([code, count]) => ({ code, count })) };
}

export function projectOutbox(record: ApprovalRecord, subject: GovernedExternalActionProposal, audit: { events: readonly AuditEvent[]; integrity: string }, autoResume = false): StudioOutbox {
  const edit = record.decision?.edit;
  const proposed = edit?.proposed ?? subject;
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
    approvalId: record.approvalId,
    status: record.status,
    ...(record.decision?.provenance ? { channel: record.decision.provenance.channel } : {}),
    autoResume,
    ...(resumed ? { resumed: { trigger: (resumed.payload as { trigger: string }).trigger, by: resumed.actor.id, at: resumed.occurredAt } } : {}),
    retries: about.filter((item) => item.type === "run.external_retry.requested").map((item) => {
      const { retry, basis } = item.payload as { retry: number; basis: string };
      return { retry, by: item.actor.id, at: item.occurredAt, basis };
    }),
    proposed: redactRecord(proposed),
    ...(record.status === "approved" ? { approved: redactRecord(edit?.approved ?? subject) } : {}),
    changes: approvalFieldChanges(record),
    editable: record.status === "pending" ? editableApprovalFields(record.editPolicy, subject as never) : [],
    fields: outboxFields(record.editPolicy, proposed, record.status === "approved" ? edit?.approved ?? subject : undefined),
    ...(record.decision?.reason ? { reason: record.decision.reason } : {}),
    ...(decided && record.resolvedBy ? { decidedBy: record.resolvedBy.id } : {}),
    ...(decided && record.resolvedAt ? { decidedAt: record.resolvedAt } : {}),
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
  readonly changes: ApprovalFieldChange[];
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
