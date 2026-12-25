import { createHash } from "node:crypto";
import { z } from "zod";
import { ApprovalDecisionSchema, ApprovalProvenanceSchema, ApprovalEditPolicySchema, ApprovalFieldPathSchema, ApprovalFieldValueSchema, ApprovalRecordSchema, PermissionClassesSchema, PrincipalSchema, RunIdSchema, NodeIdSchema, canonicalJsonStringify, emitAuditSafely, identifierSchema, isoTimestampSchema, type ApprovalDecision, type ApprovalEditPolicy, type ApprovalFieldValue, type ApprovalProvenance, type ApprovalRecord, type ApprovalResolutionDenialCode, type AuditPort, type JsonObject, type JsonValue, type Principal } from "@aao/contracts";
import { resolveAuthority, resolveRoleMembership, type GovernanceRegistry } from "@aao/governance";
import { continueWaitingWorkflow, isJsonSafe, type ContinueWaitingWorkflowRequest, type NodeExecutor, type RuntimeClock, type RuntimeTracePort, type WorkflowExecutionResult } from "@aao/runtime";

const ApprovalNodeConfigSchema = z.object({
  subjectStateKey: identifierSchema,
  permissionClasses: PermissionClassesSchema,
  requiredApproverRoleIds: z.array(identifierSchema).min(1).refine((ids) => new Set(ids).size === ids.length),
  allowSelfApproval: z.boolean().optional(),
  editPolicy: ApprovalEditPolicySchema.optional(),
  /**
   * Lets the trusted host continue the Run as soon as this Approval is
   * approved (ADR-049). Off by default. It is static Workflow configuration
   * and part of the plan fingerprint, never a reviewer's or model's choice.
   */
  autoResumeOnApproval: z.boolean().optional(),
}).strict();
export type ApprovalNodeConfig = z.infer<typeof ApprovalNodeConfigSchema>;

const RequestSchema = z.object({
  approvalId: identifierSchema, runId: RunIdSchema, nodeId: NodeIdSchema,
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/), requestedBy: PrincipalSchema,
  requiredApproverRoleIds: z.array(identifierSchema).min(1).refine((ids) => new Set(ids).size === ids.length),
  permissionClasses: PermissionClassesSchema, allowSelfApproval: z.boolean(), editPolicy: ApprovalEditPolicySchema.optional(),
}).strict();
export type ApprovalRequest = z.infer<typeof RequestSchema>;

export class ApprovalError extends Error {
  constructor(readonly code: string) { super(code); this.name = "ApprovalError"; }
}

/** SHA-256 of canonical JSON-safe run/node/revision/subject material. No payload enters the record. */
export function fingerprintApprovalSubject(runId: string, nodeId: string, revision: number, subject: unknown): string {
  if (!RunIdSchema.safeParse(runId).success || !NodeIdSchema.safeParse(nodeId).success || !Number.isSafeInteger(revision) || revision < 0 || !isJsonSafe(subject)) throw new ApprovalError("INVALID_APPROVAL_CONTEXT");
  return createHash("sha256").update(canonicalJsonStringify({ runId, nodeId, revision, subject: subject as JsonValue })).digest("hex");
}
export function approvalIdForFingerprint(runId: string, nodeId: string, fingerprint: string): string {
  return `approval:${createHash("sha256").update(canonicalJsonStringify({ runId, nodeId, fingerprint })).digest("hex")}`;
}

const EditRequestSchema = z.object({
  revision: z.number().int().nonnegative(),
  proposed: z.unknown(),
  changes: z.array(z.object({ path: ApprovalFieldPathSchema, value: ApprovalFieldValueSchema }).strict()).min(1).max(32).refine((changes) => new Set(changes.map((change) => change.path)).size === changes.length),
  reason: z.string().trim().min(1).max(1_000),
  provenance: ApprovalProvenanceSchema.optional(),
}).strict();
/** `provenance` is supplied by the trusted host that received the decision, never by the reviewer. */
export interface ApprovalDecisionOptions { reason?: string; provenance?: ApprovalProvenance }
export interface ApprovalEditRequest {
  /** State revision the original request was fingerprinted at. */
  revision: number;
  /** The exact requested subject. It is checked against the request fingerprint, never trusted. */
  proposed: JsonValue;
  changes: readonly { path: string; value: ApprovalFieldValue }[];
  reason: string;
  provenance?: ApprovalProvenance;
}
export interface ApprovalFieldChange { path: string; proposed: JsonValue; approved: JsonValue }

function readPath(subject: JsonValue, path: string): JsonValue | undefined {
  let current: JsonValue | undefined = subject;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

/** A field a reviewer can correct, with its current value and the rule for a new one. */
export type ApprovalEditableField = { readonly path: string } & (
  | { readonly type?: undefined; readonly value: string | number | boolean; readonly allowedValues: readonly (string | number | boolean)[] }
  | { readonly type: "string_list"; readonly value: readonly string[]; readonly allowedValues: readonly string[]; readonly maxItems: number }
  | { readonly type: "text"; readonly value: string; readonly format: "plain" | "markdown"; readonly maxLength: number });

const sameValue = (left: unknown, right: unknown) => canonicalJsonStringify(left as JsonValue) === canonicalJsonStringify(right as JsonValue);
/** Control characters, text-direction overrides, and broken surrogates can make a reviewer approve something else than they see. */
const UNSAFE_TEXT = /(?![\n\t])\p{Cc}|\p{Cs}|[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

function permits(field: ApprovalEditableField, value: ApprovalFieldValue): boolean {
  switch (field.type) {
    case undefined:
      return !Array.isArray(value) && field.allowedValues.includes(value) && value !== field.value;
    case "string_list":
      return Array.isArray(value) && value.length <= field.maxItems && new Set(value).size === value.length
        && value.every((item) => field.allowedValues.includes(item)) && !sameValue([...value].sort(), [...field.value].sort());
    case "text":
      return typeof value === "string" && value.trim().length > 0 && value.length <= field.maxLength && !UNSAFE_TEXT.test(value) && value !== field.value;
  }
}

/** Fields of `policy` that can be edited on this exact subject. Everything else is locked. */
export function editableApprovalFields(policy: ApprovalEditPolicy | undefined, subject: JsonValue): ApprovalEditableField[] {
  return (policy?.editable ?? []).flatMap((field): ApprovalEditableField[] => {
    const { path, when } = field;
    if (when && readPath(subject, when.path) !== when.equals) return [];
    const parsed = ApprovalFieldValueSchema.safeParse(readPath(subject, path));
    if (!parsed.success) return [];
    const value = parsed.data;
    if (!("type" in field)) return Array.isArray(value) ? [] : [{ path, value, allowedValues: [...field.allowedValues] }];
    if (field.type === "string_list") return Array.isArray(value) ? [{ path, type: field.type, value, allowedValues: [...field.allowedValues], maxItems: field.maxItems }] : [];
    return typeof value === "string" ? [{ path, type: field.type, value, format: field.format, maxLength: field.maxLength }] : [];
  });
}

/** Builds the approved subject from the proposed one, so a locked field cannot differ. */
function applyApprovalEdits(policy: ApprovalEditPolicy | undefined, proposed: JsonObject, changes: readonly { path: string; value: ApprovalFieldValue }[]): JsonObject {
  const editable = new Map(editableApprovalFields(policy, proposed).map((field) => [field.path, field]));
  const approved = structuredClone(proposed);
  for (const change of changes) {
    const field = editable.get(change.path);
    if (!field) throw new ApprovalError("APPROVAL_EDIT_NOT_ALLOWED");
    if (!permits(field, change.value)) throw new ApprovalError("APPROVAL_EDIT_INVALID");
    const segments = change.path.split(".");
    const leaf = segments.pop()!;
    let parent: JsonObject = approved;
    for (const segment of segments) parent = parent[segment] as JsonObject;
    parent[leaf] = change.value;
  }
  return approved;
}

/** The exact field-level difference of an edited approval, derived from its record. Empty when nothing was edited. */
export function approvalFieldChanges(record: ApprovalRecord): ApprovalFieldChange[] {
  const edit = record.decision?.edit;
  if (!edit) return [];
  return (record.editPolicy?.editable ?? []).flatMap(({ path }) => {
    const proposed = readPath(edit.proposed, path);
    const approved = readPath(edit.approved, path);
    return proposed === undefined || approved === undefined || sameValue(proposed, approved) ? [] : [{ path, proposed, approved }];
  });
}

/** True only if both payloads match their fingerprints and the difference is exactly what the policy permits. */
export function verifyApprovalEdit(record: ApprovalRecord): boolean {
  const edit = record.decision?.edit;
  if (!edit) return false;
  try {
    if (fingerprintApprovalSubject(record.runId, record.nodeId, edit.revision, edit.proposed) !== record.requestFingerprint) return false;
    if (fingerprintApprovalSubject(record.runId, record.nodeId, edit.revision, edit.approved) !== edit.approvedFingerprint) return false;
    const changes = approvalFieldChanges(record).map(({ path, approved }) => ({ path, value: approved as ApprovalFieldValue }));
    return changes.length > 0 && canonicalJsonStringify(applyApprovalEdits(record.editPolicy, edit.proposed, changes)) === canonicalJsonStringify(edit.approved);
  } catch { return false; }
}

/** One field that the Workflow lets a reviewer decide on, as a row for a person. */
export interface OutboxField {
  readonly path: string;
  readonly type: "choice" | "string_list" | "text";
  readonly format?: "plain" | "markdown";
  /** The value in the target system when the proposal was made, if the policy names where the proposal keeps it. */
  readonly current?: JsonValue;
  readonly proposed: JsonValue;
  /** What may execute. Absent until a human approves. */
  readonly approved?: JsonValue;
}

export function outboxFields(policy: ApprovalEditPolicy | undefined, proposed: JsonValue, approved?: JsonValue): OutboxField[] {
  return (policy?.editable ?? []).flatMap((field): OutboxField[] => {
    const value = readPath(proposed, field.path);
    if (value === undefined) return [];
    const current = field.currentPath === undefined ? undefined : readPath(proposed, field.currentPath);
    const final = approved === undefined ? undefined : readPath(approved, field.path);
    return [{
      path: field.path,
      type: "type" in field ? field.type : "choice",
      ...("type" in field && field.type === "text" ? { format: field.format } : {}),
      ...(current === undefined ? {} : { current }),
      proposed: value,
      ...(final === undefined ? {} : { approved: final }),
    }];
  });
}

/** What one Approval holds back, or let through (ADR-054). Derived from its record, never stored a second time. */
export interface OutboxItem {
  readonly approvalId: string;
  readonly status: ApprovalRecord["status"];
  readonly proposed: JsonValue;
  /** What may execute. Absent until a human approves. */
  readonly approved?: JsonValue;
  readonly changes: readonly ApprovalFieldChange[];
  /** Fields a reviewer can still correct. Empty once decided. */
  readonly editable: readonly ApprovalEditableField[];
  /** Every field the Workflow lets a reviewer decide on. */
  readonly fields: readonly OutboxField[];
  readonly reason?: string;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
}

/**
 * Describes an Approval to a person. `subject` is the value that waits at the
 * Approval Node. An edited record carries its own proposal, which wins. This
 * is a view: only the Approval Engine decides what may execute.
 */
export function describeOutbox(record: ApprovalRecord, subject: JsonValue): OutboxItem {
  const edit = record.decision?.edit;
  const proposed: JsonValue = edit?.proposed ?? subject;
  const approved: JsonValue | undefined = record.status === "approved" ? edit?.approved ?? subject : undefined;
  const decided = record.status === "approved" || record.status === "rejected";
  return {
    approvalId: record.approvalId,
    status: record.status,
    proposed,
    ...(approved === undefined ? {} : { approved }),
    changes: approvalFieldChanges(record),
    editable: record.status === "pending" ? editableApprovalFields(record.editPolicy, proposed) : [],
    fields: outboxFields(record.editPolicy, proposed, approved),
    ...(record.decision?.reason ? { reason: record.decision.reason } : {}),
    ...(decided && record.resolvedBy ? { decidedBy: record.resolvedBy.id } : {}),
    ...(decided && record.resolvedAt ? { decidedAt: record.resolvedAt } : {}),
  };
}

/** Commits Audit to the reason and edit without copying either. `undefined` for a decision that carries no evidence. */
export function approvalDecisionDigest(record: ApprovalRecord): string | undefined {
  if (!record.decision) return undefined;
  return createHash("sha256").update(canonicalJsonStringify({ domain: "aao.approval-decision.v1", approvalId: record.approvalId, status: record.status, decision: record.decision as unknown as JsonValue })).digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

function immutableRecord(record: ApprovalRecord): ApprovalRecord {
  return Object.freeze({ ...record, requestedBy: Object.freeze({ ...record.requestedBy }), ...(record.resolvedBy ? { resolvedBy: Object.freeze({ ...record.resolvedBy }) } : {}), requiredApproverRoleIds: Object.freeze([...record.requiredApproverRoleIds]) as unknown as string[], permissionClasses: Object.freeze([...record.permissionClasses]) as unknown as ApprovalRecord["permissionClasses"], ...(record.editPolicy ? { editPolicy: deepFreeze(structuredClone(record.editPolicy)) } : {}), ...(record.decision ? { decision: deepFreeze(structuredClone(record.decision)) } : {}) });
}

/**
 * Approval storage port (ADR-019). The engine owns every Approval semantic —
 * validation, eligibility, immutability, exact-request idempotency — and the
 * repository only stores validated records. `compareAndSetResolution` is the
 * atomic `pending → terminal` step: it succeeds only while the stored record
 * is still `pending`, so two resolutions can never both win. Synchronous by
 * the Sprint 12 engine contract; `@aao/durability` provides a local
 * filesystem implementation, and this package never touches storage itself.
 */
export interface ApprovalRepository {
  get(approvalId: string): ApprovalRecord | undefined;
  /** Stores a new pending record. Returns the already-stored record instead when one exists for that id (no overwrite). */
  create(record: ApprovalRecord): ApprovalRecord;
  /** Replaces a `pending` record with its resolution. Returns false, writing nothing, when the stored record is no longer `pending`. */
  compareAndSetResolution(approvalId: string, resolved: ApprovalRecord): boolean;
  /** Bounded enumeration for local inspection. Optional so historical in-process mocks keep compiling. */
  list?(): readonly ApprovalRecord[];
}

/** Process-local repository: the Sprint 12 behavior, for nondurable use. A crash loses its approvals. */
export function createInMemoryApprovalRepository(): ApprovalRepository {
  const records = new Map<string, ApprovalRecord>();
  return Object.freeze({
    get: (approvalId: string) => records.get(approvalId),
    create(record: ApprovalRecord): ApprovalRecord {
      const existing = records.get(record.approvalId);
      if (existing) return existing;
      const stored = immutableRecord(record);
      records.set(stored.approvalId, stored);
      return stored;
    },
    compareAndSetResolution(approvalId: string, resolved: ApprovalRecord): boolean {
      if (records.get(approvalId)?.status !== "pending") return false;
      records.set(approvalId, immutableRecord(resolved));
      return true;
    },
    list(): readonly ApprovalRecord[] {
      return [...records.values()].sort((left, right) => left.approvalId.localeCompare(right.approvalId));
    },
  });
}

/** Deterministic evidence of the trusted Governance configuration (ADR-019). Evidence only: it never grants or restores authority. */
export function fingerprintGovernance(governance: GovernanceRegistry): string {
  return createHash("sha256").update(canonicalJsonStringify({ domain: "aao.governance.v1", configuration: governance.configuration as unknown as JsonValue })).digest("hex");
}

/**
 * Explicit storage and clock. The trusted host supplies its Governance
 * registry and, optionally, a repository (default: process-local memory)
 * and an emit-only Audit port (ADR-021).
 *
 * Audit is recorded at this authoritative boundary, from the stored record:
 * a request when it is created, a resolution only after the repository's
 * atomic `pending → approved | rejected` transition succeeded (at the
 * record's true `resolvedAt`, by its `resolvedBy`), and a refused resolution
 * attempt with its bounded reason. Audit is one-way evidence: the engine
 * never reads it, and an Audit failure never changes or rolls back an
 * Approval decision.
 */
export function createApprovalEngine(dependencies: { governance: GovernanceRegistry; clock: RuntimeClock; repository?: ApprovalRepository; audit?: AuditPort }) {
  const repository = dependencies.repository ?? createInMemoryApprovalRepository();
  const audit = dependencies.audit;
  const auditRequested = (record: ApprovalRecord) => emitAuditSafely(audit, { type: "approval.requested", runId: record.runId, actor: { id: record.requestedBy.id, type: record.requestedBy.type }, target: { kind: "approval", approvalId: record.approvalId }, occurredAt: record.requestedAt, key: { approvalId: record.approvalId }, payload: { approvalId: record.approvalId, nodeId: record.nodeId, requiredApproverRoleIds: [...record.requiredApproverRoleIds], permissionClasses: [...record.permissionClasses], allowSelfApproval: record.allowSelfApproval, requestFingerprint: record.requestFingerprint } });
  const auditResolved = (record: ApprovalRecord) => {
    if ((record.status !== "approved" && record.status !== "rejected") || !record.resolvedBy || !record.resolvedAt) return;
    const decisionDigest = approvalDecisionDigest(record);
    emitAuditSafely(audit, { type: "approval.resolved", runId: record.runId, actor: { id: record.resolvedBy.id, type: record.resolvedBy.type }, target: { kind: "approval", approvalId: record.approvalId }, occurredAt: record.resolvedAt, key: { approvalId: record.approvalId }, payload: { approvalId: record.approvalId, nodeId: record.nodeId, decision: record.status, requestFingerprint: record.requestFingerprint, ...(decisionDigest ? { decisionDigest } : {}), ...(record.decision?.provenance ? { channel: record.decision.provenance.channel } : {}) } });
  };
  /** Only an attributable attempt (a well-formed principal) is auditable; the actor is the attempted resolver, never fabricated. */
  const auditDenied = (record: ApprovalRecord, decision: "approved" | "rejected", principal: unknown, reasonCode: ApprovalResolutionDenialCode, provenance?: ApprovalProvenance) => {
    const actor = PrincipalSchema.safeParse(principal);
    if (!actor.success) return;
    const occurredAt = dependencies.clock.now();
    emitAuditSafely(audit, { type: "approval.resolution_denied", runId: record.runId, actor: { id: actor.data.id, type: actor.data.type }, target: { kind: "approval", approvalId: record.approvalId }, occurredAt, key: { approvalId: record.approvalId, resolverId: actor.data.id, decision, reasonCode, at: occurredAt }, payload: { approvalId: record.approvalId, nodeId: record.nodeId, attemptedDecision: decision, reasonCode, ...(ApprovalProvenanceSchema.safeParse(provenance).success ? { channel: provenance!.channel } : {}) } });
  };
  const continued = new Set<string>();
  const getApproval = (id: string) => repository.get(id);
  const sameRequest = (existing: ApprovalRecord, input: ApprovalRequest) =>
    existing.requestFingerprint === input.requestFingerprint && existing.runId === input.runId && existing.nodeId === input.nodeId &&
    canonicalJsonStringify({ requestedBy: existing.requestedBy, permissionClasses: existing.permissionClasses, requiredApproverRoleIds: existing.requiredApproverRoleIds, allowSelfApproval: existing.allowSelfApproval, editPolicy: existing.editPolicy ?? null }) === canonicalJsonStringify({ requestedBy: input.requestedBy, permissionClasses: input.permissionClasses, requiredApproverRoleIds: input.requiredApproverRoleIds, allowSelfApproval: input.allowSelfApproval, editPolicy: input.editPolicy ?? null });
  /**
   * Exact-request idempotent: the same approval id with the same run, node,
   * fingerprint, and request metadata returns the stored record — including
   * an already-resolved one, which is never reopened or duplicated, so an
   * Approval Node can be replayed safely after a crash. Anything else under
   * that id is `APPROVAL_REQUEST_MISMATCH`.
   */
  const requestApproval = (input: ApprovalRequest): ApprovalRecord => {
    const parsed = RequestSchema.safeParse(input);
    if (!parsed.success) throw new ApprovalError("INVALID_APPROVAL_CONTEXT");
    if (resolveAuthority(dependencies.governance, parsed.data.requestedBy, parsed.data.permissionClasses).decision !== "ALLOW") throw new ApprovalError("APPROVAL_REQUESTER_NOT_AUTHORIZED");
    const existing = repository.get(parsed.data.approvalId);
    if (existing) {
      if (!sameRequest(existing, parsed.data)) throw new ApprovalError("APPROVAL_REQUEST_MISMATCH");
      // Same stored record, same audit event: the recorder deduplicates an exact-request replay.
      auditRequested(existing);
      return existing;
    }
    const record = ApprovalRecordSchema.parse({ schemaVersion: 2, ...parsed.data, status: "pending", requestedAt: dependencies.clock.now() });
    const stored = repository.create(record);
    if (!sameRequest(stored, parsed.data)) throw new ApprovalError("APPROVAL_REQUEST_MISMATCH");
    auditRequested(stored);
    return stored;
  };
  /** Eligibility = trusted registered human + current required-role membership + the self-approval rule. The approver need not hold the action's permissions. */
  const resolverIneligibility = (record: ApprovalRecord, principal: unknown): "APPROVAL_HUMAN_REQUIRED" | "APPROVAL_RESOLVER_NOT_ELIGIBLE" | "APPROVAL_SELF_APPROVAL_FORBIDDEN" | undefined => {
    const parsed = PrincipalSchema.safeParse(principal);
    if (!parsed.success || parsed.data.type !== "user") return "APPROVAL_HUMAN_REQUIRED";
    const membership = resolveRoleMembership(dependencies.governance, parsed.data);
    if (!membership || !membership.roleIds.some((role) => record.requiredApproverRoleIds.includes(role))) return "APPROVAL_RESOLVER_NOT_ELIGIBLE";
    if (!record.allowSelfApproval && record.requestedBy.id === parsed.data.id) return "APPROVAL_SELF_APPROVAL_FORBIDDEN";
    return undefined;
  };
  const resolve = (id: string, status: "approved" | "rejected" | "expired" | "cancelled", principal?: Principal, evidence?: (prior: ApprovalRecord) => ApprovalDecision | undefined, provenance?: ApprovalProvenance): ApprovalRecord => {
    const prior = repository.get(id);
    if (!prior) throw new ApprovalError("APPROVAL_NOT_FOUND");
    const human = status === "approved" || status === "rejected";
    if (prior.status !== "pending") {
      if (human) auditDenied(prior, status, principal, "APPROVAL_ALREADY_RESOLVED", provenance);
      throw new ApprovalError("APPROVAL_ALREADY_RESOLVED");
    }
    if (human) {
      const ineligible = resolverIneligibility(prior, principal);
      if (ineligible) {
        auditDenied(prior, status, principal, ineligible, provenance);
        throw new ApprovalError(ineligible);
      }
    }
    // Eligibility is settled first: an ineligible principal learns nothing about whether an edit would be valid.
    const decision = evidence?.(prior);
    const resolvedAt = dependencies.clock.now();
    if (!isoTimestampSchema.safeParse(resolvedAt).success) throw new ApprovalError("INVALID_APPROVAL_CONTEXT");
    const parsed = ApprovalRecordSchema.safeParse({ ...prior, status, resolvedAt, ...(principal ? { resolvedBy: principal } : {}), ...(decision ? { decision } : {}) });
    if (!parsed.success) throw new ApprovalError("INVALID_APPROVAL_CONTEXT");
    // Atomic pending → terminal: a concurrent resolution that won first makes this one fail, never overwrite.
    if (!repository.compareAndSetResolution(id, parsed.data)) {
      if (human) auditDenied(prior, status, principal, "APPROVAL_ALREADY_RESOLVED", provenance);
      throw new ApprovalError("APPROVAL_ALREADY_RESOLVED");
    }
    const stored = repository.get(id)!;
    // Source-time Audit: emitted only after the authoritative transition committed, from the stored record.
    auditResolved(stored);
    return stored;
  };
  const withEvidence = (options?: ApprovalDecisionOptions) => (): ApprovalDecision | undefined => {
    if (options?.provenance !== undefined && !ApprovalProvenanceSchema.safeParse(options.provenance).success) throw new ApprovalError("INVALID_APPROVAL_CONTEXT");
    if (options?.reason === undefined && options?.provenance === undefined) return undefined;
    const parsed = ApprovalDecisionSchema.safeParse({ ...(options.reason !== undefined ? { reason: options.reason } : {}), ...(options.provenance ? { provenance: options.provenance } : {}) });
    if (!parsed.success) throw new ApprovalError("APPROVAL_REASON_INVALID");
    return parsed.data;
  };
  /**
   * Approves a corrected subject (ADR-048). The decision and the exact
   * approved payload commit in one compare-and-set, so there is never an
   * approved record whose payload is missing. Any refusal leaves it pending.
   */
  const approveWithEdits = (id: string, principal: Principal, edit: ApprovalEditRequest): ApprovalRecord => resolve(id, "approved", principal, (prior) => {
    const parsed = EditRequestSchema.safeParse(edit);
    if (!parsed.success) throw new ApprovalError("APPROVAL_EDIT_INVALID");
    const { revision, changes, reason, provenance } = parsed.data;
    const proposed = parsed.data.proposed;
    if (proposed === null || typeof proposed !== "object" || Array.isArray(proposed) || !isJsonSafe(proposed)) throw new ApprovalError("APPROVAL_REQUEST_MISMATCH");
    if (fingerprintApprovalSubject(prior.runId, prior.nodeId, revision, proposed) !== prior.requestFingerprint) throw new ApprovalError("APPROVAL_REQUEST_MISMATCH");
    const approved = applyApprovalEdits(prior.editPolicy, proposed as JsonObject, changes);
    return { reason, edit: { revision, proposed: structuredClone(proposed) as JsonObject, approved, approvedFingerprint: fingerprintApprovalSubject(prior.runId, prior.nodeId, revision, approved) }, ...(provenance ? { provenance } : {}) };
  }, edit?.provenance);
  /**
   * A stored approval is evidence, never permanent authority. Before an
   * approved record is consumed, current Governance must still allow the
   * requester the stored permission classes and still find the resolver an
   * eligible registered human in a required role.
   */
  const revalidateApproved = (record: ApprovalRecord): "APPROVAL_REQUESTER_NOT_AUTHORIZED" | "APPROVAL_RESOLVER_NOT_ELIGIBLE" | undefined => {
    if (resolveAuthority(dependencies.governance, record.requestedBy, record.permissionClasses).decision !== "ALLOW") return "APPROVAL_REQUESTER_NOT_AUTHORIZED";
    if (record.status === "approved" && resolverIneligibility(record, record.resolvedBy) !== undefined) return "APPROVAL_RESOLVER_NOT_ELIGIBLE";
    return undefined;
  };
  const claimContinuation = (id: string): boolean => { if (continued.has(id)) return false; continued.add(id); return true; };
  const releaseContinuation = (id: string): void => { continued.delete(id); };
  return Object.freeze({ requestApproval, getApproval, claimContinuation, releaseContinuation, revalidateApproved, governanceFingerprint: fingerprintGovernance(dependencies.governance), approve: (id: string, principal: Principal, options?: ApprovalDecisionOptions) => resolve(id, "approved", principal, withEvidence(options), options?.provenance), approveWithEdits, reject: (id: string, principal: Principal, options?: ApprovalDecisionOptions) => resolve(id, "rejected", principal, withEvidence(options), options?.provenance), expire: (id: string) => resolve(id, "expired"), cancel: (id: string, principal?: Principal) => resolve(id, "cancelled", principal) });
}
export type ApprovalEngine = ReturnType<typeof createApprovalEngine>;

/** Host-only callback supplies the requester; workflow state and node config cannot do so. */
export function createApprovalNodeExecutor(engine: ApprovalEngine, requesterForRun: (runId: string) => Principal): NodeExecutor {
  return {
    kind: "approval",
    // Crash recovery (ADR-019): the approval id is derived from the exact request and creation is exact-request idempotent, so replay never duplicates.
    recoverySafety: () => "safe",
    validateConfig({ node }) { return ApprovalNodeConfigSchema.safeParse(node.config).success ? { ok: true } : { ok: false, issues: ["Invalid approval node configuration."] }; },
    async execute({ runId, node, state, step, trace }) {
      const config = ApprovalNodeConfigSchema.parse(node.config);
      const subject = state.values[config.subjectStateKey];
      if (subject === undefined || !isJsonSafe(subject)) return { ok: false, failure: { namespace: "approval", code: "INVALID_APPROVAL_CONTEXT", category: "VALIDATION" } };
      const requestedBy = PrincipalSchema.parse(requesterForRun(runId));
      const requestFingerprint = fingerprintApprovalSubject(runId, node.id, state.revision, subject);
      const approvalId = approvalIdForFingerprint(runId, node.id, requestFingerprint);
      const record = engine.requestApproval({ approvalId, runId, nodeId: node.id, requestFingerprint, requestedBy, requiredApproverRoleIds: config.requiredApproverRoleIds, permissionClasses: config.permissionClasses, allowSelfApproval: config.allowSelfApproval ?? false, ...(config.editPolicy ? { editPolicy: config.editPolicy } : {}) });
      // Request metadata only (ADR-020): the subject and its payload are never traced; the fingerprint binds them.
      await trace?.emit({ type: "approval.requested", span: trace.span, parentSpan: { kind: "run" }, key: { approvalId }, payload: { approvalId, step, requestedBy: { id: record.requestedBy.id, type: record.requestedBy.type }, requiredApproverRoleIds: [...record.requiredApproverRoleIds], permissionClasses: [...record.permissionClasses], allowSelfApproval: record.allowSelfApproval, requestFingerprint: record.requestFingerprint } });
      return { ok: true, wait: { kind: "approval", referenceId: approvalId, requestFingerprint } };
    },
  };
}

/** Recompute against authoritative state before passing the current fingerprint to Runtime. */
export function currentApprovalFingerprint(execution: { run: { runId: string }; state: { revision: number; values: Record<string, JsonValue> }; wait?: { nodeId: string } }, config: ApprovalNodeConfig): string {
  if (!execution.wait) throw new ApprovalError("INVALID_APPROVAL_CONTEXT");
  const parsed = ApprovalNodeConfigSchema.parse(config);
  const subject = execution.state.values[parsed.subjectStateKey];
  return fingerprintApprovalSubject(execution.run.runId, execution.wait.nodeId, execution.state.revision, subject);
}

/**
 * Trusted host bridge: read the engine's immutable record, recompute the
 * exact subject, and — for an approved record — revalidate current
 * requester authority and resolver eligibility before continuation. A
 * revoked approval leaves the Run waiting; it never continues.
 */
export async function continueApprovedWorkflow(engine: ApprovalEngine, request: Omit<ContinueWaitingWorkflowRequest, "approval" | "currentRequestFingerprint" | "approvedSubject">): Promise<WorkflowExecutionResult> {
  const wait = request.execution.wait;
  const record = wait ? engine.getApproval(wait.referenceId) : undefined;
  if (!record) return { ok: false, failure: { code: "INVALID_APPROVAL_CONTEXT", message: "INVALID_APPROVAL_CONTEXT" }, execution: request.execution };
  const node = request.plan.nodesById[wait!.nodeId];
  const config = ApprovalNodeConfigSchema.safeParse(node?.config);
  if (!config.success) return { ok: false, failure: { code: "INVALID_APPROVAL_CONTEXT", message: "INVALID_APPROVAL_CONTEXT" }, execution: request.execution };
  let currentRequestFingerprint: string;
  try { currentRequestFingerprint = currentApprovalFingerprint(request.execution, config.data); }
  catch { return { ok: false, failure: { code: "APPROVAL_REQUEST_MISMATCH", message: "APPROVAL_REQUEST_MISMATCH" }, execution: request.execution }; }
  if (record.status === "approved" && currentRequestFingerprint === record.requestFingerprint) {
    const revoked = engine.revalidateApproved(record);
    if (revoked) return { ok: false, failure: { code: revoked, message: revoked, category: "AUTHORIZATION", retryable: false }, execution: request.execution };
  }
  const edit = record.status === "approved" ? record.decision?.edit : undefined;
  if (edit && !verifyApprovalEdit(record)) return { ok: false, failure: { code: "APPROVAL_REQUEST_MISMATCH", message: "APPROVAL_REQUEST_MISMATCH" }, execution: request.execution };
  if (record.status !== "pending" && currentRequestFingerprint === record.requestFingerprint) {
    if (!engine.claimContinuation(record.approvalId)) return { ok: false, failure: { code: "INVALID_APPROVAL_CONTEXT", message: "INVALID_APPROVAL_CONTEXT" }, execution: request.execution };
  }
  if (record.status !== "pending" && currentRequestFingerprint === record.requestFingerprint) {
    await traceApprovalResolved(request.options?.trace, { runId: record.runId, workflowId: request.plan.workflow.id, workflowVersion: request.plan.workflow.version }, record);
  }
  try {
    const result = await continueWaitingWorkflow({ ...request, approval: record, currentRequestFingerprint, ...(edit ? { approvedSubject: { stateKey: config.data.subjectStateKey, value: edit.approved } } : {}) });
    // After a failed durable write the stored Run decides what happened, so this process may try again.
    if (!result.ok && ["INVALID_APPROVAL_CONTEXT", "APPROVAL_REQUEST_MISMATCH", "APPROVAL_STILL_PENDING", "INVALID_RUNTIME_INPUT", "DURABILITY_PERSISTENCE_FAILED"].includes(result.failure.code)) engine.releaseContinuation(record.approvalId);
    return result;
  } catch (error) { engine.releaseContinuation(record.approvalId); throw error; }
}

/**
 * Reports a consumed Approval resolution (ADR-020): status, the resolver's
 * stable principal id/type for a human decision, and the authoritative
 * `resolvedAt`. No reason text, profile data, or subject. Observational
 * only: a trace failure is swallowed and never affects continuation.
 */
export async function traceApprovalResolved(trace: RuntimeTracePort | undefined, run: { runId: string; workflowId: string; workflowVersion: string }, record: ApprovalRecord): Promise<void> {
  if (!trace || record.status === "pending" || record.resolvedAt === undefined) return;
  try {
    await trace.emit({ type: "approval.resolved", ...run, nodeId: record.nodeId, span: { kind: "run" }, key: { approvalId: record.approvalId }, payload: { approvalId: record.approvalId, status: record.status, ...(record.resolvedBy ? { resolvedBy: { id: record.resolvedBy.id, type: record.resolvedBy.type } } : {}), resolvedAt: record.resolvedAt, ...(record.decision?.provenance ? { channel: record.decision.provenance.channel } : {}) } });
  } catch {
    // Observability failure is never execution truth.
  }
}
