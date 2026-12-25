import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvalDecisionDigest, approvalFieldChanges, editableApprovalFields, verifyApprovalEdit } from "@aao/approval";
import { ApprovalRecordSchema, type JsonObject } from "@aao/contracts";
import { createAuditRecorder, createFileAuditStore } from "@aao/observability";
import { matchingApprovedRecord } from "@aao/tool-runtime";
import { createAAO, createFileDurabilityStore, defineGovernance, defineTool, defineWorkflow, type Principal } from "../src/index.js";
import { alice, bob, governanceInput, mallory, testClock } from "./support.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

const TOOL = { id: "crm.update", version: "1.0.0" };
const proposal = (mode = "update"): JsonObject => ({
  schemaVersion: 1,
  kind: "governed_external_action",
  toolRef: TOOL,
  operation: "crm.update",
  target: { system: "aao.reference.crm", resourceType: "account", resourceId: "account-001" },
  arguments: { accountId: "account-001", mode, status: "gold" },
  providerIdempotency: "none",
});

async function world(options: { mode?: string; editPolicy?: boolean; requesterIsManager?: boolean; editable?: JsonObject[]; args?: JsonObject } = {}) {
  const root = mkdtempSync(join(tmpdir(), "aao-edit-"));
  roots.push(root);
  const executed: unknown[] = [];
  const audit = createFileAuditStore({ root: join(root, "audit") });
  const governance = governanceInput();
  if (options.requesterIsManager) governance.bindings.push({ id: "alice.manager", actorId: alice.id, roleId: "manager", status: "active" });
  const open = () => createAAO({
    governance: defineGovernance(governance),
    principalForRun: () => alice,
    clock: testClock(),
    audit: createAuditRecorder({ store: audit }),
    tools: [defineTool({
      spec: { schemaVersion: 1, ...TOOL, name: "Update", inputSchema: { type: "object", additionalProperties: true }, outputSchema: { type: "object", properties: { verified: { type: "boolean" } }, required: ["verified"], additionalProperties: false }, permissionClasses: ["external_side_effect"] },
      idempotency: "execution_id",
      external: { operation: "crm.update", targetSystem: "aao.reference.crm", providerIdempotency: "none" },
      handler: { execute: async ({ input }) => { executed.push(input); return { ok: true, output: { verified: true } }; } },
    })],
    durability: { store: createFileDurabilityStore({ root }) },
    externalExecution: { enabled: true, tools: [TOOL] },
  });
  const workflow = defineWorkflow({
    schemaVersion: 1, id: "edit.flow", version: "1.0.0", name: "Edit", entryNodeId: "approve",
    nodes: [
      { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"], ...(options.editPolicy === false ? {} : { editPolicy: { editable: options.editable ?? [{ path: "arguments.status", allowedValues: ["gold", "silver"], when: { path: "arguments.mode", equals: "update" } }] } }) } },
      { id: "update", kind: "tool", config: { toolRef: TOOL, inputStateKey: "proposal", resultStateKey: "result" } },
      { id: "done", kind: "final_output", config: {} },
    ],
    edges: [{ sourceNodeId: "approve", targetNodeId: "update" }, { sourceNodeId: "update", targetNodeId: "done" }],
  });
  const app = open();
  const base = proposal(options.mode);
  const proposed: JsonObject = { ...base, arguments: { ...(base.arguments as JsonObject), ...options.args } };
  await app.prepareWorkflow(workflow).execute({ runId: "run.edit", initialState: { runId: "run.edit", revision: 0, values: { proposal: proposed } } });
  const id = app.approvals.list()[0]!.approvalId;
  const edit = (over: Partial<Parameters<typeof app.approvals.approveWithEdits>[2]> = {}, by: Principal = bob) =>
    app.approvals.approveWithEdits(id, by, { revision: 0, proposed, changes: [{ path: "arguments.status", value: "silver" }], reason: "Contract is silver tier.", ...over });
  return { root, app, id, proposed, executed, audit, edit, resume: () => open().prepareWorkflow(workflow).resume("run.edit"), record: () => app.approvals.get(id)! };
}
const code = (work: () => unknown): string | undefined => {
  try { work(); return undefined; } catch (error) { return (error as { code?: string }).code; }
};

describe("edited approvals (ADR-048)", () => {
  it("executes only the edited subject and keeps the exact change provable after a restart", async () => {
    const { edit, resume, executed, record, audit, proposed } = await world();
    const approved = edit();
    expect(approved.status).toBe("approved");
    expect(approvalFieldChanges(approved)).toEqual([{ path: "arguments.status", proposed: "gold", approved: "silver" }]);
    expect(verifyApprovalEdit(record())).toBe(true);
    expect(executed).toEqual([]);

    const completed = await resume();
    expect(completed.execution?.run.status).toBe("COMPLETED");
    const expected = { ...proposed, arguments: { ...(proposed.arguments as JsonObject), status: "silver" } };
    expect(executed).toEqual([expected]);
    expect(completed.execution?.state.values.proposal).toEqual(expected);
    await resume();
    expect(executed).toHaveLength(1);

    const event = (await audit.getStream("run:run.edit")).find((item) => item.type === "approval.resolved")!;
    expect((event.payload as { decisionDigest?: string }).decisionDigest).toBe(approvalDecisionDigest(record()));
    expect(JSON.stringify(event)).not.toMatch(/silver/);
    expect((await audit.verifyStream("run:run.edit")).valid).toBe(true);
  });

  it("refuses the requester and a non-reviewer before looking at the edit", async () => {
    const { edit, record, resume, executed } = await world();
    for (const [by, expected] of [[mallory, "APPROVAL_RESOLVER_NOT_ELIGIBLE"], [alice, "APPROVAL_RESOLVER_NOT_ELIGIBLE"], [{ id: "svc.robot", type: "service" }, "APPROVAL_HUMAN_REQUIRED"]] as const) {
      expect(code(() => edit({}, by))).toBe(expected);
      expect(code(() => edit({ changes: [{ path: "target.system", value: "evil" }] }, by))).toBe(expected);
    }
    expect(record().status).toBe("pending");
    expect((await resume()).execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    expect(executed).toEqual([]);
  });

  it("refuses self-approval by edit even when the requester holds the reviewer role", async () => {
    const { edit, record } = await world({ requesterIsManager: true });
    expect(code(() => edit({}, alice))).toBe("APPROVAL_SELF_APPROVAL_FORBIDDEN");
    expect(record().status).toBe("pending");
    expect(edit().status).toBe("approved");
  });

  it("makes the external gate reject the original draft once an edit is approved", async () => {
    const { edit, proposed } = await world();
    const approved = edit();
    const match = (subject: JsonObject) => matchingApprovedRecord({ runId: "run.edit", revision: 5, proposal: subject as never, toolRef: TOOL, toolExecutionId: "tool.one", approvals: [approved] });
    expect(match(proposed)).toBeUndefined();
    expect(match(approved.decision!.edit!.approved)).toBe(approved);
  });

  it("refuses every edit outside the policy and leaves the Approval pending", async () => {
    const { edit, record, proposed } = await world();
    const change = (path: string, value: unknown) => ({ changes: [{ path, value }] as { path: string; value: string }[] });
    for (const path of ["arguments.accountId", "arguments.mode", "target.system", "target.resourceId", "operation", "toolRef.id", "arguments.unknown", "arguments"]) {
      expect(code(() => edit(change(path, "silver"))), path).toBe("APPROVAL_EDIT_NOT_ALLOWED");
    }
    for (const bad of [change("arguments.status", "platinum"), change("arguments.status", "gold"), change("arguments.status", { a: 1 }), change("__proto__.status", "silver"), change("arguments.constructor", "silver"), change("../status", "silver"), { changes: [] }, { reason: " " }, { reason: "x".repeat(1_001) }, { extra: true } as never]) {
      expect(code(() => edit(bad)), JSON.stringify(bad).slice(0, 80)).toBe("APPROVAL_EDIT_INVALID");
    }
    for (const stale of [{ revision: 1 }, { proposed: { ...proposed, operation: "crm.delete" } }, { proposed: null }]) {
      expect(code(() => edit(stale))).toBe("APPROVAL_REQUEST_MISMATCH");
    }
    expect(record()).toMatchObject({ status: "pending" });
    expect(record().decision).toBeUndefined();
  });

  it("honours the policy condition and refuses edits when no policy exists", async () => {
    const abstain = await world({ mode: "abstain" });
    expect(editableApprovalFields(abstain.record().editPolicy, abstain.proposed)).toEqual([]);
    expect(code(() => abstain.edit())).toBe("APPROVAL_EDIT_NOT_ALLOWED");
    const none = await world({ editPolicy: false });
    expect(code(() => none.edit())).toBe("APPROVAL_EDIT_NOT_ALLOWED");
    expect(none.record().editPolicy).toBeUndefined();
  });

  it("lets exactly one decision win and never executes after a rejection", async () => {
    const { app, id, edit, resume, executed, record } = await world();
    app.approvals.reject(id, bob, { reason: "Wrong account." });
    expect(code(() => edit())).toBe("APPROVAL_ALREADY_RESOLVED");
    expect(record().decision).toEqual({ reason: "Wrong account." });
    expect((await resume()).execution?.run.status).toBe("FAILED");
    expect(executed).toEqual([]);
  });

  it("fails closed when a stored edit no longer matches its fingerprints", async () => {
    const { edit, root, resume, executed } = await world();
    edit();
    const file = join(root, "approvals", readdirSync(join(root, "approvals"))[0]!);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll('"silver"', '"bronze"'));
    const result = await resume();
    expect(result.ok).toBe(false);
    expect(executed).toEqual([]);
  });

  it("rejects malformed decision evidence and still reads records without any", async () => {
    const { edit, record } = await world();
    const pending = record();
    const approved = edit();
    const parses = (value: unknown) => ApprovalRecordSchema.safeParse(value).success;
    expect(parses(approved)).toBe(true);
    expect(parses({ ...pending, decision: { reason: "early" } })).toBe(false);
    expect(parses({ ...approved, status: "rejected" })).toBe(false);
    expect(parses({ ...approved, decision: { edit: approved.decision!.edit } })).toBe(false);
    expect(parses({ ...approved, editPolicy: undefined })).toBe(false);
    const { decision: _decision, editPolicy: _policy, ...legacy } = approved;
    expect(parses(legacy)).toBe(true);
    expect(approvalDecisionDigest(legacy)).toBeUndefined();
  });
});

describe("edited approvals with lists and text (Sprint 45)", () => {
  const editable: JsonObject[] = [
    { path: "arguments.status", allowedValues: ["gold", "silver"] },
    { path: "arguments.labels", type: "string_list", allowedValues: ["bug", "docs", "question"], maxItems: 2 },
    { path: "arguments.comment", type: "text", format: "markdown", maxLength: 60 },
  ];
  const args = { labels: ["bug"], comment: "Thanks.\nWe will look." };
  const multi = () => world({ editable, args });
  const LABELS = "arguments.labels";
  const COMMENT = "arguments.comment";

  it("approves several field types in one decision, and proves each change", async () => {
    const { edit, resume, executed, record, proposed } = await multi();
    const markdown = "Hi <b>there</b>,\n\n- one\n- two";
    const approved = edit({ changes: [{ path: LABELS, value: ["docs", "bug"] }, { path: COMMENT, value: markdown }] });
    expect(approvalFieldChanges(approved)).toEqual([
      { path: LABELS, proposed: ["bug"], approved: ["docs", "bug"] },
      { path: COMMENT, proposed: args.comment, approved: markdown },
    ]);
    expect(verifyApprovalEdit(record())).toBe(true);
    expect((await resume()).execution?.run.status).toBe("COMPLETED");
    expect(executed).toEqual([{ ...proposed, arguments: { ...(proposed.arguments as JsonObject), labels: ["docs", "bug"], comment: markdown } }]);
  });

  it("describes each field to a reviewer with its own rule", async () => {
    const { proposed } = await multi();
    expect(editableApprovalFields({ editable } as never, proposed)).toEqual([
      { path: "arguments.status", value: "gold", allowedValues: ["gold", "silver"] },
      { path: LABELS, type: "string_list", value: ["bug"], allowedValues: ["bug", "docs", "question"], maxItems: 2 },
      { path: COMMENT, type: "text", value: args.comment, format: "markdown", maxLength: 60 },
    ]);
    // A value of another type than the policy names is locked, not converted.
    expect(editableApprovalFields({ editable } as never, { arguments: { status: ["gold"], labels: "bug", comment: 5 } })).toEqual([]);
  });

  it.each([
    ["a label outside the set", LABELS, ["bug", "admin"]],
    ["a repeated label", LABELS, ["docs", "docs"]],
    ["too many labels", LABELS, ["bug", "docs", "question"]],
    ["the same labels", LABELS, ["bug"]],
    ["text for a list", LABELS, "docs"],
    ["a list for text", COMMENT, ["docs"]],
    ["a list for a choice", "arguments.status", ["silver"]],
    ["blank text", COMMENT, " \n "],
    ["the same text", COMMENT, args.comment],
    ["long text", COMMENT, "x".repeat(61)],
    ["a carriage return", COMMENT, "a\rb"],
    ["an escape character", COMMENT, "a\u001bb"],
    ["a text-direction override", COMMENT, "a\u202eb"],
    ["a broken surrogate", COMMENT, "a\ud800b"],
  ])("refuses %s and leaves the Approval pending", async (_name, path, value) => {
    const { edit, record } = await multi();
    expect(code(() => edit({ changes: [{ path, value: value as string }] }))).toBe("APPROVAL_EDIT_INVALID");
    expect(record()).toMatchObject({ status: "pending" });
    expect(record().decision).toBeUndefined();
  });

  it("applies no change when one of several is refused", async () => {
    const { edit, record } = await multi();
    expect(code(() => edit({ changes: [{ path: LABELS, value: ["docs"] }, { path: "target.resourceId", value: "other" }] }))).toBe("APPROVAL_EDIT_NOT_ALLOWED");
    expect(record().status).toBe("pending");
  });

  it("detects a stored list or text that was changed after the decision", async () => {
    const { edit } = await multi();
    const approved = edit({ changes: [{ path: LABELS, value: ["docs"] }] });
    const forged = structuredClone(approved) as unknown as { decision: { edit: { approved: { arguments: { labels: string[] } } } } };
    forged.decision.edit.approved.arguments.labels = ["question"];
    expect(verifyApprovalEdit(forged as never)).toBe(false);
    expect(approvalDecisionDigest(forged as never)).not.toBe(approvalDecisionDigest(approved));
  });
});
