import { existsSync } from "node:fs";
import { join } from "node:path";
import { createFileAuditStore, createFileTraceStore } from "@aao/observability";
import { GovernedExternalActionProposalSchema, parseGovernedExternalActionProposal, type AuditEvent, type GovernedExternalActionProposal, type TraceEvent } from "@aao/contracts";
import type { OutboxField } from "@aao/approval";
import type { DurableBackend, DurableCheckpoint } from "@aao/durability";

const SENSITIVE = /secret|password|token|apikey|authorization|credential/i;

export function observabilityRoots(durabilityRoot: string): { trace: string; audit: string } {
  return { trace: join(durabilityRoot, "trace"), audit: join(durabilityRoot, "audit") };
}

export async function loadTraceEvents(durabilityRoot: string | undefined, runId: string): Promise<{ events?: TraceEvent[]; health: "healthy" | "unavailable" | "corrupt" }> {
  if (!durabilityRoot) return { health: "unavailable" };
  const root = observabilityRoots(durabilityRoot).trace;
  if (!existsSync(root)) return { health: "unavailable" };
  try {
    const events = await createFileTraceStore({ root }).getRunTrace(runId);
    if (events.length === 0) return { health: "unavailable" };
    return { events, health: "healthy" };
  } catch {
    return { health: "corrupt" };
  }
}

export async function loadAuditEvents(durabilityRoot: string | undefined, runIds: readonly string[]): Promise<{ events: AuditEvent[]; available: boolean; integrity: "verified" | "invalid" | "unavailable" }> {
  if (!durabilityRoot) return { events: [], available: false, integrity: "unavailable" };
  const root = observabilityRoots(durabilityRoot).audit;
  if (!existsSync(root)) return { events: [], available: false, integrity: "unavailable" };
  const store = createFileAuditStore({ root });
  const events: AuditEvent[] = [];
  let invalid = false;
  for (const runId of runIds) {
    const stream = `run:${runId}`;
    try {
      const verified = await store.verifyStream(stream);
      if (!verified.valid) invalid = true;
      events.push(...await store.getStream(stream));
    } catch {
      invalid = true;
    }
  }
  return {
    events: events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)),
    available: true,
    integrity: invalid ? "invalid" : "verified",
  };
}

type LoadedTrace = Awaited<ReturnType<typeof loadTraceEvents>>;
type LoadedAudit = Awaited<ReturnType<typeof loadAuditEvents>>;

export async function loadBackendTrace(backend: DurableBackend, runId: string): Promise<LoadedTrace> {
  try {
    const events = await backend.readTrace(runId);
    return events.length === 0 ? { health: "unavailable" } : { events, health: "healthy" };
  } catch {
    return { health: "corrupt" };
  }
}

export async function loadBackendAudit(backend: DurableBackend, runIds: readonly string[]): Promise<LoadedAudit> {
  const { events, valid } = await backend.readAudit(runIds);
  return { events: events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)), available: true, integrity: valid ? "verified" : "invalid" };
}

export function redactRecord(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactRecord);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE.test(key) ? "[redacted]" : redactRecord(item);
    }
    return out;
  }
  return value;
}

export function proposalFromCheckpoint(checkpoint: DurableCheckpoint | undefined, subjectStateKey: string | undefined): GovernedExternalActionProposal | undefined {
  if (!checkpoint || !subjectStateKey) return undefined;
  return parseGovernedExternalActionProposal(checkpoint.executionSnapshot.stateSnapshot.values[subjectStateKey]);
}

/** Why Studio cannot show the subject. It names the fields that are wrong, never their values. */
export function subjectProblem(checkpoint: DurableCheckpoint | undefined, subjectStateKey: string | undefined): string {
  const subject = subjectStateKey === undefined ? undefined : checkpoint?.executionSnapshot.stateSnapshot.values[subjectStateKey];
  if (subject === undefined) return "Exact Approval subject cannot be retrieved from durable state.";
  const issues = GovernedExternalActionProposalSchema.safeParse(subject).error?.issues ?? [];
  const fields = [...new Set(issues.map((issue) => issue.path.join(".") || "the proposal itself"))].slice(0, 5);
  return `The Workflow made a proposal that is not valid, so it cannot be approved here. Check: ${fields.join(", ")}.`;
}

/** One corrected choice reads best as old and new. Any other proposal shows what it assumes and what it asks for. */
export function beforeAfter(proposal: GovernedExternalActionProposal, fields: readonly OutboxField[]): { before: unknown; after: unknown } {
  const only = fields.length === 1 ? fields[0] : undefined;
  if (only?.current !== undefined) return { before: only.current, after: only.approved ?? only.proposed };
  return { before: redactRecord(proposal.providerPreconditions ?? null), after: redactRecord(proposal.arguments) };
}
