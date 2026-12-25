import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@aao/contracts";
import { compareTraceWithExecution, createAuditRecorder, createFileAuditStore, createFileTraceStore, createTraceRecorder, deriveRunMetrics } from "@aao/observability";
import { createAAO, createFileDurabilityStore, defineGovernance, defineTool, defineWorkflow, type ResumeWorkflowOptions, type ToolHandlerResult, type ToolReconcileResult } from "../src/index.js";
import { alice, bob, governanceInput, testClock } from "./support.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

const RUN = "run.resume";
const TOOL = { id: "crm.update", version: "1.0.0" };
const proposed: JsonObject = {
  schemaVersion: 1, kind: "governed_external_action", toolRef: TOOL, operation: "crm.update",
  target: { system: "aao.reference.crm", resourceType: "account", resourceId: "account-001" },
  arguments: { accountId: "account-001", status: "gold" }, providerIdempotency: "none",
};
const ok: ToolHandlerResult = { ok: true, output: { verified: true } };
const rejected = (code: string): ToolHandlerResult => ({ ok: false, code });

async function world(options: { autoResume?: boolean; answers?: ToolHandlerResult[]; reconcile?: () => Promise<ToolReconcileResult> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "aao-resume-"));
  roots.push(root);
  const written: JsonObject[] = [];
  const answers = [...(options.answers ?? [])];
  const auditStore = createFileAuditStore({ root: join(root, "audit") });
  const traceStore = createFileTraceStore({ root: join(root, "trace") });
  const governance = governanceInput();
  const clock = testClock();
  const audit = createAuditRecorder({ store: auditStore, clock });
  const trace = createTraceRecorder({ store: traceStore, clock });
  const open = () => createAAO({
    governance: defineGovernance(governance), principalForRun: () => alice, clock, audit, trace,
    tools: [defineTool({
      spec: { schemaVersion: 1, ...TOOL, name: "Update", inputSchema: { type: "object", additionalProperties: true }, outputSchema: { type: "object", properties: { verified: { type: "boolean" } }, required: ["verified"], additionalProperties: false }, permissionClasses: ["external_side_effect"] },
      idempotency: "execution_id",
      external: { operation: "crm.update", targetSystem: "aao.reference.crm", providerIdempotency: "none" },
      handler: { execute: async ({ input }) => { written.push(input as JsonObject); return answers.shift() ?? ok; }, ...(options.reconcile ? { reconcile: options.reconcile } : {}) },
    })],
    durability: { store: createFileDurabilityStore({ root }) },
    externalExecution: { enabled: true, tools: [TOOL] },
  });
  const workflow = defineWorkflow({
    schemaVersion: 1, id: "resume.flow", version: "1.0.0", name: "Resume", entryNodeId: "approve",
    nodes: [
      { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"], ...(options.autoResume === undefined ? {} : { autoResumeOnApproval: options.autoResume }), editPolicy: { editable: [{ path: "arguments.status", allowedValues: ["gold", "silver"] }] } } },
      { id: "update", kind: "tool", config: { toolRef: TOOL, inputStateKey: "proposal", resultStateKey: "result" } },
      { id: "done", kind: "final_output", config: {} },
    ],
    edges: [{ sourceNodeId: "approve", targetNodeId: "update" }, { sourceNodeId: "update", targetNodeId: "done" }],
  });
  const app = open();
  await app.prepareWorkflow(workflow).execute({ runId: RUN, initialState: { runId: RUN, revision: 0, values: { proposal: proposed } } });
  const id = app.approvals.list()[0]!.approvalId;
  const resume = (trigger?: ResumeWorkflowOptions["trigger"]) => open().prepareWorkflow(workflow).resume(RUN, trigger ? { trigger } : undefined);
  return {
    root, app, id, written, governance, resume,
    failureOf: async (trigger: ResumeWorkflowOptions["trigger"]) => { const result = await resume(trigger); return result.ok ? undefined : (result.failure.details as { durabilityCode?: string } | undefined)?.durabilityCode ?? result.failure.code; },
    auditOf: async (type: string) => (await auditStore.getStream(`run:${RUN}`)).filter((event) => event.type === type),
    auditValid: async () => (await auditStore.verifyStream(`run:${RUN}`)).valid,
    auditHealth: () => audit.health(),
    trace: () => traceStore.getRunTrace(RUN),
    traceIssues: () => trace.health().issues,
    action: async () => (await app.runs.inspect(RUN))!.externalActions![0]!,
  };
}
const provenance = { channel: "remote-link", verification: { method: "hmac-sha256", evidenceId: "token.1", issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-01T01:00:00.000Z" } };

describe("policy-driven resume (ADR-049)", () => {
  it.each([undefined, false])("refuses automatic resume unless the Approval Node allows it (%s)", async (autoResume) => {
    const { app, id, failureOf, written, resume } = await world({ ...(autoResume === undefined ? {} : { autoResume }) });
    app.approvals.approve(id, bob);
    expect(await failureOf("approval")).toBe("DURABILITY_AUTO_RESUME_NOT_ALLOWED");
    expect(written).toEqual([]);
    expect((await resume("manual")).execution?.run.status).toBe("COMPLETED");
  });

  it("continues only an approved wait, and records the approver and the resumer separately", async () => {
    const { app, id, resume, written, auditOf, auditValid, trace, traceIssues } = await world({ autoResume: true });
    expect((await resume("approval")).execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    expect(written).toEqual([]);
    app.approvals.approve(id, bob, { provenance });
    const results = await Promise.all([resume("approval"), resume("approval"), resume("approval")].map((work) => work.catch((error: unknown) => error)));
    expect(results.some((result) => (result as { execution?: { run: { status: string } } }).execution?.run.status === "COMPLETED")).toBe(true);
    expect((await resume("approval")).execution?.run.status).toBe("COMPLETED");
    expect(written).toHaveLength(1);

    const [resumed, ...more] = await auditOf("run.resumed");
    expect(more).toEqual([]);
    expect(resumed).toMatchObject({ actor: { id: "aao.auto-resume", type: "service" }, payload: { trigger: "approval", approvalId: id, requesterId: alice.id, approvedBy: bob, approvalChannel: "remote-link" } });
    expect((await auditOf("approval.resolved"))[0]).toMatchObject({ actor: bob, payload: { channel: "remote-link" } });
    expect(app.approvals.get(id)!.decision).toEqual({ provenance });
    expect(await auditValid()).toBe(true);
    const events = await trace();
    expect(events.find((event) => event.type === "run.resumed")!.payload).toMatchObject({ trigger: "approval", resumedBy: { id: "aao.auto-resume" }, approvedBy: bob, approvalChannel: "remote-link" });
    expect(traceIssues()).toEqual([]);
  });

  it.each(["recovery", "auto_retry"] as const)("refuses %s on a store that cannot prove a lease (ADR-051)", async (trigger) => {
    const { app, id, resume, failureOf, written } = await world({ autoResume: true, answers: [rejected("RATE_LIMITED")] });
    expect(await failureOf(trigger)).toBe("DURABILITY_AUTO_RESUME_NOT_ALLOWED");
    app.approvals.approve(id, bob);
    await resume("approval");
    expect(await failureOf(trigger)).toBe("DURABILITY_AUTO_RESUME_NOT_ALLOWED");
    expect(written).toHaveLength(1);
  });

  it("does not continue a rejected Approval automatically", async () => {
    const { app, id, failureOf, written } = await world({ autoResume: true });
    app.approvals.reject(id, bob, { reason: "No evidence." });
    expect(await failureOf("approval")).toBe("DURABILITY_AUTO_RESUME_NOT_ALLOWED");
    expect(written).toEqual([]);
  });

  it("records the requester for a manual resume, and the channel of a refused decision", async () => {
    const { app, id, resume, auditOf } = await world();
    expect(() => app.approvals.approve(id, alice, { provenance })).toThrow("APPROVAL_RESOLVER_NOT_ELIGIBLE");
    app.approvals.approve(id, bob);
    await resume("manual");
    expect((await auditOf("run.resumed"))[0]).toMatchObject({ actor: alice, payload: { trigger: "manual", approvedBy: bob } });
    expect((await auditOf("approval.resolution_denied"))[0]).toMatchObject({ payload: { channel: "remote-link" } });
  });
});

describe("retry of a failed external write (ADR-049)", () => {
  it("keeps how long the provider asked to wait, next to its refusal", async () => {
    const { app, id, resume, action } = await world({ autoResume: true, answers: [{ ok: false, code: "RATE_LIMITED", retryable: true, retryAfterMs: 42_000 }] });
    app.approvals.approve(id, bob);
    await resume("approval");
    expect((await action()).outcome).toEqual({ status: "provider_rejected", reasonCode: "RATE_LIMITED", retryAfterMs: 42_000 });
  });

  it("retries a refused write with the exact edited payload and no second Approval", async () => {
    const { app, id, resume, written, auditOf, auditValid, auditHealth, trace, traceIssues, action } = await world({ autoResume: true, answers: [rejected("RATE_LIMITED"), rejected("PROVIDER_REJECTED")] });
    app.approvals.approveWithEdits(id, bob, { revision: 0, proposed, changes: [{ path: "arguments.status", value: "silver" }], reason: "Contract is silver tier.", provenance });
    expect((await resume("approval")).execution?.run.status).toBe("FAILED");
    expect((await action()).outcome).toEqual({ status: "provider_rejected", reasonCode: "RATE_LIMITED" });
    // Neither an automatic nor an ordinary resume repeats the write.
    await resume("approval"); await resume("manual"); await resume();
    expect(written).toHaveLength(1);

    expect((await resume("retry")).execution?.run.status).toBe("FAILED");
    const done = await resume("retry");
    expect(done.execution?.run.status).toBe("COMPLETED");
    expect(written.map((input) => (input.arguments as JsonObject).status)).toEqual(["silver", "silver", "silver"]);
    expect(app.approvals.list()).toHaveLength(1);
    expect((await resume("retry")).execution?.run.status).toBe("COMPLETED");
    expect(written).toHaveLength(3);

    expect((await auditOf("run.external_retry.requested")).map((event) => [event.actor.id, event.payload])).toEqual([1, 2].map((retry) => [alice.id, { nodeId: "update", approvalId: id, retry, basis: "provider_rejected" }]));
    expect(await auditOf("tool.access.allowed")).toHaveLength(3);
    expect(await auditValid()).toBe(true);
    expect(auditHealth().issues).toEqual([]);
    const events = await trace();
    expect(events.filter((event) => ["run.failed", "run.reopened", "run.completed"].includes(event.type)).map((event) => event.type)).toEqual(["run.failed", "run.reopened", "run.failed", "run.reopened", "run.completed"]);
    expect(traceIssues()).toEqual([]);
    expect(compareTraceWithExecution(events, done.execution!)).toEqual({ valid: true, issues: [] });
    const metrics = deriveRunMetrics({ trace: events });
    expect(metrics.ok && metrics.metrics.runStatus).toBe("COMPLETED");
  });

  it.each([
    ["the target changed", [rejected("PRECONDITION_FAILED")], undefined, "DURABILITY_RETRY_TARGET_CHANGED"],
    ["the Tool cannot check an unknown outcome", [rejected("EXTERNAL_OUTCOME_UNKNOWN")], undefined, "DURABILITY_RETRY_OUTCOME_UNKNOWN"],
    ["the check proves nothing", [rejected("EXTERNAL_OUTCOME_UNKNOWN")], async () => ({ status: "indeterminate" as const }), "DURABILITY_RETRY_OUTCOME_UNKNOWN"],
    ["the check throws", [rejected("EXTERNAL_OUTCOME_UNKNOWN")], async () => { throw new Error("offline"); }, "DURABILITY_RETRY_OUTCOME_UNKNOWN"],
    ["the evidence is not valid", [rejected("EXTERNAL_OUTCOME_UNKNOWN")], async () => ({ status: "applied" as const, output: { verified: false } }), "DURABILITY_RETRY_OUTCOME_UNKNOWN"],
  ])("refuses when %s", async (_name, answers, reconcile, code) => {
    const { app, id, resume, failureOf, written } = await world({ answers, ...(reconcile ? { reconcile } : {}) });
    app.approvals.approve(id, bob);
    await resume("manual");
    expect(await failureOf("retry")).toBe(code);
    expect(written).toHaveLength(1);
    expect((await app.runs.inspect(RUN))!.status).toBe("FAILED");
  });

  it("confirms an unknown write that did take effect, without writing again", async () => {
    const { app, id, resume, written, action, auditOf } = await world({ answers: [rejected("EXTERNAL_OUTCOME_UNKNOWN")], reconcile: async () => ({ status: "applied", output: { verified: true } }) });
    app.approvals.approve(id, bob);
    await resume("manual");
    expect((await resume("retry")).execution?.run.status).toBe("COMPLETED");
    expect(written).toHaveLength(1);
    expect(await action()).toMatchObject({ outcome: { status: "confirmed" }, recoveryStatus: "reconciled" });
    expect((await auditOf("run.external_retry.requested"))[0]!.payload).toMatchObject({ basis: "verified_applied" });
  });

  it("repeats an unknown write only after a read proved it did not take effect", async () => {
    const { app, id, resume, written } = await world({ answers: [rejected("EXTERNAL_OUTCOME_UNKNOWN")], reconcile: async () => ({ status: "not_applied" }) });
    app.approvals.approve(id, bob);
    await resume("manual");
    expect((await resume("retry")).execution?.run.status).toBe("COMPLETED");
    expect(written).toHaveLength(2);
  });

  it("refuses when the Approval lost its authority, or nothing external failed", async () => {
    const { app, id, resume, failureOf, governance, written } = await world({ answers: [rejected("RATE_LIMITED")] });
    expect(await failureOf("retry")).toBe("DURABILITY_RETRY_NOT_ALLOWED");
    app.approvals.approve(id, bob);
    await resume("manual");
    governance.bindings = governance.bindings.filter((binding) => binding.actorId !== bob.id);
    expect(await failureOf("retry")).toBe("DURABILITY_RETRY_APPROVAL_INVALID");
    expect(written).toHaveLength(1);
  });

  it("stops after a bounded number of retries", async () => {
    const { app, id, resume, failureOf, written } = await world({ answers: Array.from({ length: 10 }, () => rejected("RATE_LIMITED")) });
    app.approvals.approve(id, bob);
    await resume("manual");
    for (let retry = 0; retry < 5; retry += 1) expect((await resume("retry")).execution?.run.status).toBe("FAILED");
    expect(await failureOf("retry")).toBe("DURABILITY_RETRY_EXHAUSTED");
    expect(written).toHaveLength(6);
  });

  it("resumes a crash right after the reopened boundary, but never repeats a write that had started", async () => {
    const { root, app, id, resume, written, failureOf } = await world({ answers: [rejected("RATE_LIMITED")] });
    app.approvals.approve(id, bob);
    await resume("manual");
    expect((await resume("retry")).execution?.run.status).toBe("COMPLETED");
    // Rewind durable truth to the reopened boundary, as if the process died there.
    const runDir = join(root, "runs", readdirSync(join(root, "runs"))[0]!);
    const checkpoints = readdirSync(join(runDir, "checkpoints")).sort();
    const reopenedAt = checkpoints.findIndex((name) => JSON.parse(readFileSync(join(runDir, "checkpoints", name), "utf8")).reopened !== undefined);
    for (const name of checkpoints.slice(reopenedAt + 1)) rmSync(join(runDir, "checkpoints", name));
    const operations = readdirSync(join(runDir, "operations")).sort();
    const retried = operations.filter((name) => { const op = JSON.parse(readFileSync(join(runDir, "operations", name), "utf8")); return op.nodeId === "update" && op.outcome?.kind === "success"; })[0]!;
    const later = operations.filter((name) => JSON.parse(readFileSync(join(runDir, "operations", name), "utf8")).nodeId === "done");
    for (const name of later) rmSync(join(runDir, "operations", name));
    const path = join(runDir, "operations", retried);
    const { outcome: _outcome, completedAt: _completedAt, ...started } = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...started, status: "STARTED" }));
    expect(await failureOf("manual")).toBe("DURABILITY_UNSAFE_REPLAY");
    expect(await failureOf("approval")).toBe("DURABILITY_AUTO_RESUME_NOT_ALLOWED");
    expect(await failureOf("retry")).toBe("DURABILITY_RETRY_NOT_ALLOWED");
    expect(written).toHaveLength(2);
    rmSync(path);
    // The journal still holds the confirmed result, so the resumed Run reuses it.
    expect((await resume("manual")).execution?.run.status).toBe("COMPLETED");
    expect(written).toHaveLength(2);
  });
});
