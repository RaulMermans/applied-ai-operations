import { createAAO, createFileDurabilityStore, defineCaseWorkspace, defineGovernance, defineTool, defineWorkflow, describeOutbox, type DeterministicExecutor, type GovernedExternalActionProposal, type JsonValue, type OutboxItem, type Principal } from "@aao/framework";

/** A Case Workspace and an editable Outbox (ADR-054), built from public exports only. */
const requester: Principal = { id: "user.requester", type: "user" };
const reviewer: Principal = { id: "user.reviewer", type: "user" };
const TOOL = { id: "records.update", version: "1.0.0" };
const files = defineCaseWorkspace({ artifacts: ["brief.md", "findings.json"] });
const written: JsonValue[] = [];

const propose: DeterministicExecutor = {
  id: "case.propose", version: "1.0.0",
  async execute({ state, runId }) {
    const run = { runId, values: state.values };
    const workspace = files.write(run, { "brief.md": "# Record 7\n\n- Tier now: silver\n", "findings.json": JSON.stringify({ tier: "gold" }) });
    if (!workspace.ok) return workspace;
    const proposal: GovernedExternalActionProposal = {
      schemaVersion: 1, kind: "governed_external_action", toolRef: TOOL, operation: TOOL.id,
      target: { system: "example.records", resourceType: "record", resourceId: "team/7" },
      arguments: { previous: { tier: "silver", tags: [] }, tier: "gold", tags: ["new"], note: "Upgrade." },
      providerPreconditions: { version: 3 }, providerIdempotency: "none",
    };
    return { ok: true, statePatch: { ...workspace.value, proposal: JSON.parse(JSON.stringify(proposal)) } };
  },
};
const update = defineTool({
  spec: { schemaVersion: 1, ...TOOL, name: "Update a record", permissionClasses: ["external_side_effect"], inputSchema: { type: "object", additionalProperties: true }, outputSchema: { type: "object", additionalProperties: true } },
  idempotency: "execution_id",
  external: { operation: TOOL.id, targetSystem: "example.records", providerIdempotency: "none", conditionalWrite: true },
  handler: { async execute({ input }) { written.push(input as JsonValue); return { ok: true, output: { verified: true } }; } },
});
const workflow = defineWorkflow({
  schemaVersion: 1, id: "sdk.case-outbox", version: "1.0.0", name: "Case and Outbox", entryNodeId: "propose",
  nodes: [
    { id: "propose", kind: "deterministic", config: { executorRef: { id: propose.id, version: propose.version } } },
    { id: "approve", kind: "approval", config: {
      subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["reviewer"], allowSelfApproval: false,
      editPolicy: { editable: [
        { path: "arguments.tier", currentPath: "arguments.previous.tier", allowedValues: ["bronze", "silver", "gold"] },
        { path: "arguments.tags", currentPath: "arguments.previous.tags", type: "string_list", allowedValues: ["new", "vip"], maxItems: 2 },
        { path: "arguments.note", type: "text", format: "plain", maxLength: 200 },
      ] },
    } },
    { id: "update", kind: "tool", config: { toolRef: TOOL, inputStateKey: "proposal", resultStateKey: "result" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [{ sourceNodeId: "propose", targetNodeId: "approve" }, { sourceNodeId: "approve", targetNodeId: "update" }, { sourceNodeId: "update", targetNodeId: "done" }],
});

const app = createAAO({
  governance: defineGovernance({
    actors: [requester, reviewer],
    roles: [{ id: "requester", version: "1.0.0", permissionClasses: ["external_side_effect"] }, { id: "reviewer", version: "1.0.0", permissionClasses: ["read_only"] }],
    bindings: [{ id: "requester.binding", actorId: requester.id, roleId: "requester", status: "active" }, { id: "reviewer.binding", actorId: reviewer.id, roleId: "reviewer", status: "active" }],
    policies: [],
  }),
  principalForRun: () => requester, tools: [update], deterministicExecutors: [propose],
  durability: { store: createFileDurabilityStore({ root: ".aao-case-outbox" }) },
  externalExecution: { enabled: true, tools: [TOOL] },
});
const prepared = app.prepareWorkflow(workflow);
const runId = `run.case.${Date.now()}`;
const waiting = await prepared.execute({ runId, initialState: { runId, revision: 0, values: {} } });
const approvalId = waiting.execution?.wait?.referenceId;
if (!waiting.execution || !approvalId || written.length !== 0) throw new Error("The Run did not wait for its Approval");
const { values, revision } = waiting.execution.state;

const brief = files.read({ runId, values }, "brief.md");
const otherRun = files.read({ runId: "run.other", values }, "brief.md");
if (!brief.ok || !brief.value.includes("silver") || otherRun.ok || otherRun.code !== "WORKSPACE_CROSS_RUN_REFUSED") throw new Error("The Case Workspace is not limited to its Run");

const proposed = values.proposal!;
const pending: OutboxItem = describeOutbox(app.approvals.get(approvalId)!, proposed);
const current = pending.fields.map((field) => field.current ?? null);
if (JSON.stringify(current) !== '["silver",[],null]' || pending.editable.length !== 3 || pending.approved !== undefined) throw new Error("The Outbox does not describe the proposal");

const edit = (changes: { path: string; value: string | string[] }[]) => app.approvals.approveWithEdits(approvalId, reviewer, { revision, proposed, changes, reason: "Checked with the customer." });
let lockedField: string | undefined;
try { edit([{ path: "target.resourceId", value: "team/8" }]); } catch (error) { lockedField = (error as { code?: string }).code; }
if (lockedField !== "APPROVAL_EDIT_NOT_ALLOWED") throw new Error("A locked field was not refused");
edit([{ path: "arguments.tier", value: "bronze" }, { path: "arguments.tags", value: ["vip"] }, { path: "arguments.note", value: "Downgrade." }]);

const completed = await prepared.resume(runId);
const decided = describeOutbox(app.approvals.get(approvalId)!, proposed);
if (completed.execution?.run.status !== "COMPLETED" || Number(written.length) !== 1 || JSON.stringify(written[0]) !== JSON.stringify(decided.approved)) throw new Error("Something other than the approved payload was written");
console.log(JSON.stringify({ example: "case-outbox", waiting: waiting.execution.run.status, lockedField, otherRun: otherRun.code, changes: decided.changes.map((change) => change.path), completed: completed.execution.run.status, writes: written.length, externalSystemUpdated: false }));
