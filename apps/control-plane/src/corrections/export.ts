import { CorrectionError, correctionEvaluation, type CorrectionCase } from "@aao/evaluation";
import { canonicalJsonStringify, type AuditEvent, type JsonValue } from "@aao/contracts";
import type { DurabilityStore } from "@aao/durability";
import { exportCorrection, type StudioOutbox } from "../studio/case-workspace.js";
import type { createProjectStudioAggregation } from "../studio/project-source.js";
import { REDACTED, createRedactor } from "./redact.js";

/** One project's records, of one tenant. */
export interface CorrectionSource {
  readonly studio: ReturnType<typeof createProjectStudioAggregation>;
  readonly store: DurabilityStore;
  audit(runId: string): Promise<{ events: readonly AuditEvent[]; integrity: "verified" | "invalid" | "unavailable" }>;
  readonly secrets: readonly (readonly [kind: string, value: string])[];
}

export type RefusalCode =
  /** The Audit chain is damaged, or the stored decision does not match it. */
  | "CORRECTION_EVIDENCE_MISMATCH"
  /** There is no Audit entry, so nothing proves the decision. */
  | "CORRECTION_NOT_VERIFIED"
  /** A value that the test must compare holds something private. */
  | "CORRECTION_PRIVATE_VALUE"
  /** The edit changed only case or spacing. */
  | "CORRECTION_NOTHING_TO_COMPARE"
  | "CORRECTION_INVALID";

export interface CorrectionExport {
  readonly exported: { runId: string; correction: CorrectionCase }[];
  readonly refused: { runId: string; approvalId: string; code: RefusalCode }[];
}

const at = (payload: unknown, path: string): unknown => path.split(".").reduce<unknown>((value, key) => value !== null && typeof value === "object" && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined, payload);
const canonical = (value: unknown) => canonicalJsonStringify((value ?? null) as JsonValue);

/** A JSON file is redacted by its keys too. A file that is not valid JSON is text. */
function redactFile(redactor: ReturnType<typeof createRedactor>, name: string, content: string): string {
  if (!name.endsWith(".json")) return redactor.text(content);
  try { return JSON.stringify(redactor.json(JSON.parse(content)), null, 2); } catch { return redactor.text(content); }
}

/** Every corrected or refused proposal of one Workflow, as redacted cases. It reads only, and it never decides that a case is good. */
export async function exportCorrections(source: CorrectionSource, filter: { workflowId: string; runId?: string }): Promise<CorrectionExport> {
  const result: CorrectionExport = { exported: [], refused: [] };
  for (const runId of filter.runId ? [filter.runId] : await source.store.listRunIds()) {
    const manifest = await source.store.getRun(runId);
    if (manifest?.workflowId !== filter.workflowId) continue;
    const detail = await source.studio.run(runId);
    for (const outbox of detail?.outbox ?? []) {
      if (outbox.status !== "rejected" && !(outbox.status === "approved" && outbox.changes.length > 0)) continue;
      const refuse = (code: RefusalCode) => { result.refused.push({ runId, approvalId: outbox.approvalId, code }); };
      const verified = exportCorrection(detail!.summary, outbox, detail!.workspace);
      const audit = await source.audit(runId);
      const event = audit.events.find((item) => item.type === "approval.resolved" && item.payload.approvalId === outbox.approvalId);
      if (!verified || typeof event?.payload.decisionDigest !== "string") { refuse(outbox.evidence === "mismatch" || audit.integrity === "invalid" ? "CORRECTION_EVIDENCE_MISMATCH" : "CORRECTION_NOT_VERIFIED"); continue; }

      const people = [manifest.requester?.id, outbox.decidedBy].flatMap((id) => id ? [["person", id] as const] : []);
      const redactor = createRedactor([...source.secrets, ...people]);
      const fields = (outbox.fields ?? []).map(({ path, type }) => ({ path, type }));
      const proposed = redactor.json(outbox.proposed);
      const approved = verified.decision === "edited" ? redactor.json(outbox.approved) : null;
      if (holdsPrivateValue(outbox, proposed, approved, fields.map((field) => field.path))) { refuse("CORRECTION_PRIVATE_VALUE"); continue; }

      const input = (await source.store.getLatestCheckpoint(runId))?.executionSnapshot.stateSnapshot.values.request;
      const correction = {
        schemaVersion: 1, kind: "aao.correction", caseId: verified.caseId,
        workflowId: verified.workflowId, workflowVersion: verified.workflowVersion, decision: verified.decision,
        input: redactor.json(input ?? null),
        artifacts: (detail!.workspace?.artifacts ?? []).map(({ name, sha256, content }) => ({ name, sha256, content: redactFile(redactor, name, content) })),
        proposedPayload: proposed, approvedPayload: approved, fields,
        changes: verified.changes.map(({ path }) => ({ path, proposed: at(proposed, path), approved: at(approved, path) })),
        reason: verified.reason === null ? null : redactor.text(verified.reason),
        audit: { streamId: event.streamId, sequence: event.sequence, eventHash: event.eventHash, decisionDigest: event.payload.decisionDigest },
        redactions: { ...redactor.counts },
      } as CorrectionCase;
      // Only a case that already works as a test leaves.
      try { correctionEvaluation(correction); } catch (error) { refuse(error instanceof CorrectionError && error.code === "CORRECTION_NOTHING_TO_COMPARE" ? error.code : "CORRECTION_INVALID"); continue; }
      result.exported.push({ runId, correction });
    }
  }
  return result;
}

/** A redacted value cannot be compared with what a model writes later, so such a case is refused and never weakened. */
function holdsPrivateValue(outbox: StudioOutbox, proposed: unknown, approved: unknown, paths: readonly string[]): boolean {
  const compared = paths.length > 0 ? paths : ["arguments"];
  return ([[outbox.proposed, proposed], ...(approved === null ? [] : [[outbox.approved, approved]])] as [unknown, unknown][])
    .some(([before, after]) => compared.some((path) => canonical(at(before, path)) !== canonical(at(after, path)) || REDACTED.test(canonical(at(after, path)))));
}
