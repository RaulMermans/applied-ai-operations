import { describe, expect, it } from "vitest";
import {
  AUDIT_GENESIS_HASH,
  AgentSpecSchema,
  ApprovalRecordSchema,
  AuditEventSchema,
  CapabilitySpecSchema,
  EvalResultSchema,
  GovernanceConfigurationSchema,
  JsonObjectSchema,
  JsonValueSchema,
  ModelPolicySpecSchema,
  PermissionClassesSchema,
  PolicyDecisionSchema,
  RunRecordSchema,
  RunStateSchema,
  StateSnapshotSchema,
  ToolSpecSchema,
  TraceEventSchema,
  WorkflowSchema,
  canonicalJsonStringify,
} from "../src/index.js";
import {
  agentSpecFixture,
  approvalRecordFixture,
  capabilitySpecFixture,
  governedOperationalWorkflowFixture,
  minimalWorkflowFixture,
  runRecordFixture,
  toolSpecFixture,
} from "./fixtures.js";

const nodeStartedEvent = {
  schemaVersion: 2 as const,
  eventId: "evt.0123456789abcdef0123456789abcdef",
  traceId: "0123456789abcdef0123456789abcdef",
  runId: "run-0001",
  sequence: 1,
  occurredAt: "2026-10-08T12:00:00Z",
  type: "node.started" as const,
  workflowId: "sales.lead-qualification",
  workflowVersion: "1.0.0",
  nodeId: "prepare",
  spanId: "0123456789abcdef",
  parentSpanId: "fedcba9876543210",
  status: "started" as const,
  payload: { kind: "deterministic", step: 1, attempt: 1, maxAttempts: 1, stateRevision: 0, recoveryReplay: false },
};

type Schema = { safeParse: (value: unknown) => { success: boolean; data?: unknown } };

function expectAccept(schema: Schema, value: unknown): unknown {
  const parsed = schema.safeParse(value);
  expect(parsed.success, `expected accept: ${summarize(value)}`).toBe(true);
  if (!parsed.success) return undefined;
  const roundTrip = schema.safeParse(JSON.parse(JSON.stringify(parsed.data)));
  expect(roundTrip.success).toBe(true);
  expect(roundTrip.data).toEqual(parsed.data);
  return parsed.data;
}

function expectReject(schema: Schema, value: unknown): void {
  expect(schema.safeParse(value).success, `expected reject: ${summarize(value)}`).toBe(false);
}

function summarize(value: unknown): string {
  try {
    return JSON.stringify(value).slice(0, 180);
  } catch {
    return String(value);
  }
}

const governance = {
  actors: [{ id: "user.alice", type: "user" }],
  roles: [{ id: "operator", version: "1.0.0", permissionClasses: ["read_only"] }],
  bindings: [{ id: "alice.operator", actorId: "user.alice", roleId: "operator", status: "active" }],
  policies: [{ id: "default.deny-destructive", rules: [{ id: "deny-destructive", effect: "DENY", permissionClasses: ["destructive"] }] }],
};

const evalResult = {
  schemaVersion: 2,
  resultId: `evr.${"a".repeat(64)}`,
  evalRef: { id: "tool.lookup-required", version: "1.0.0" },
  graderRef: { id: "aao.tool-usage", version: "1.0.0" },
  mode: "OFFLINE",
  targetType: "tool_use",
  evidenceFingerprint: "c".repeat(64),
  status: "passed",
  assertions: [{ id: "tool.required:local.lookup:1.0.0", status: "passed", evidenceRefs: ["trace://run.eval/event/1"] }],
  evidenceRefs: ["fixture://flagship-approved"],
};

const auditEvent = {
  schemaVersion: 1,
  eventId: `aud.${"1".repeat(32)}`,
  streamId: "run:run.audit",
  sequence: 0,
  occurredAt: "2026-10-08T12:00:00.000Z",
  type: "approval.resolved",
  runId: "run.audit",
  actor: { id: "user.bob", type: "user" },
  action: "approval.resolve",
  target: { kind: "approval", approvalId: "approval:1" },
  outcome: "approved",
  payload: { approvalId: "approval:1", nodeId: "approval", decision: "approved", requestFingerprint: "a".repeat(64) },
  previousHash: AUDIT_GENESIS_HASH,
  eventHash: "b".repeat(64),
};

describe("Sprint 32B schema compatibility corpus (Zod 3 baseline)", () => {
  it("accepts representative valid contracts and round-trips through JSON", () => {
    expectAccept(WorkflowSchema, minimalWorkflowFixture);
    expectAccept(WorkflowSchema, governedOperationalWorkflowFixture);
    expectAccept(ToolSpecSchema, toolSpecFixture);
    expectAccept(CapabilitySpecSchema, capabilitySpecFixture);
    expectAccept(AgentSpecSchema, agentSpecFixture);
    expectAccept(ApprovalRecordSchema, approvalRecordFixture);
    expectAccept(RunRecordSchema, runRecordFixture);
    expectAccept(RunStateSchema, { runId: "run-0001", revision: 0, values: { proposal: { target: "account-a" } } });
    expectAccept(StateSnapshotSchema, { runId: "run-0001", revision: 1, values: {}, capturedAt: "2026-09-23T12:05:00Z" });
    expectAccept(GovernanceConfigurationSchema, governance);
    expectAccept(PolicyDecisionSchema, { decision: "REQUIRE_APPROVAL", reasonCodes: ["external_side_effect_requires_approval"] });
    expectAccept(EvalResultSchema, evalResult);
    expectAccept(TraceEventSchema, nodeStartedEvent);
    expectAccept(AuditEventSchema, auditEvent);
    expectAccept(ModelPolicySpecSchema, { schemaVersion: 1, id: "default.reasoning-model", version: "1.0.0", name: "Reasoning", requiredCapabilities: ["structured-output"] });
  });

  it("rejects unknown fields, missing required properties, and invalid unions", () => {
    expectReject(WorkflowSchema, { ...minimalWorkflowFixture, extra: true });
    expectReject(WorkflowSchema, { ...minimalWorkflowFixture, schemaVersion: 2 });
    expectReject(ToolSpecSchema, { ...toolSpecFixture, permissionClasses: ["admin"] });
    expectReject(ApprovalRecordSchema, { ...approvalRecordFixture, status: "pending", resolvedBy: { id: "reviewer", type: "user" } });
    expectReject(RunRecordSchema, { ...runRecordFixture, status: "DONE" });
    expectReject(PermissionClassesSchema, ["read_only", "read_only"]);
    expectReject(EvalResultSchema, { ...evalResult, score: 2 });
    expectReject(TraceEventSchema, { ...nodeStartedEvent, payload: { ...nodeStartedEvent.payload, prompt: "x" } });
    expectReject(AuditEventSchema, { ...auditEvent, outcome: "rejected" });
    expectReject(AgentSpecSchema, { ...agentSpecFixture, skillRefs: Array.from({ length: 65 }, (_, i) => `skill.${i}`) });
  });

  it("preserves canonical JSON key order for fingerprints of workflow-shaped data", () => {
    const a = canonicalJsonStringify({ b: 2, a: 1 });
    const b = canonicalJsonStringify({ a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":1,"b":2}');
  });

  it("documents current Zod 3 record, optional, and numeric semantics used by AAO", () => {
    expectAccept(JsonObjectSchema, { "0": 1, nested: { ok: true } });
    expectReject(JsonObjectSchema, { fn: () => 1 });
    expectReject(JsonValueSchema, Number.NaN);
    expectReject(JsonValueSchema, Number.POSITIVE_INFINITY);
    const optionalDescription = WorkflowSchema.safeParse({ ...minimalWorkflowFixture, description: undefined });
    expect(optionalDescription.success).toBe(true);
    expectReject(WorkflowSchema, { ...minimalWorkflowFixture, nodes: [] });
  });

  it("does not treat upstream issue-message wording as the public diagnostic contract", () => {
    const parsed = WorkflowSchema.safeParse({ ...minimalWorkflowFixture, id: "" });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues[0]?.code).toBeDefined();
    expect(typeof parsed.error.issues[0]?.message).toBe("string");
  });
});
