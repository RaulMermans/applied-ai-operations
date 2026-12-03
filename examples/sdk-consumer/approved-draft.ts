import { createAAO, defineGovernance, defineTool, defineWorkflow, type Principal } from "@aao/framework";

const requester: Principal = { id: "user.requester", type: "user" };
const approver: Principal = { id: "user.approver", type: "user" };
let draftCalls = 0;
const localDrafts = new Map<string, { accountId: string; change: string }>();
const governance = defineGovernance({
  actors: [requester, approver],
  roles: [
    { id: "requester", version: "1.0.0", permissionClasses: ["write_draft"] },
    { id: "approver", version: "1.0.0", permissionClasses: ["write_draft"] },
  ],
  bindings: [
    { id: "requester.binding", actorId: requester.id, roleId: "requester", status: "active" },
    { id: "approver.binding", actorId: approver.id, roleId: "approver", status: "active" },
  ],
  policies: [],
});
const draft = defineTool({
  spec: {
    schemaVersion: 1, id: "operations.create-draft", version: "1.0.0", name: "Create local draft",
    inputSchema: { type: "object", properties: { accountId: { type: "string" }, change: { type: "string" } }, required: ["accountId", "change"], additionalProperties: false },
    outputSchema: { type: "object", properties: { draftId: { type: "string" } }, required: ["draftId"], additionalProperties: false },
    permissionClasses: ["write_draft"],
  },
  handler: { async execute({ input }) {
    draftCalls++;
    const proposal = input as { accountId: string; change: string };
    const draftId = `local-${proposal.accountId}`;
    localDrafts.set(draftId, proposal);
    return { ok: true, output: { draftId } };
  } },
});
const workflow = defineWorkflow({
  schemaVersion: 1, id: "sdk.approved-draft", version: "1.0.0", name: "Approved local draft", entryNodeId: "approve",
  nodes: [
    { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["write_draft"], requiredApproverRoleIds: ["approver"] } },
    { id: "draft", kind: "tool", config: { toolRef: { id: "operations.create-draft", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "draft" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [{ sourceNodeId: "approve", targetNodeId: "draft" }, { sourceNodeId: "draft", targetNodeId: "done" }],
});
const app = createAAO({ governance, tools: [draft], principalForRun: () => requester });
const prepared = app.prepareWorkflow(workflow);
const start = (runId: string) => prepared.execute({
  runId, initialState: { runId, revision: 0, values: { proposal: { accountId: "acct-001", change: "Update billing contact" } } },
});
const pending = await start("run.approved");
if (!pending.ok || pending.execution?.run.status !== "WAITING_FOR_APPROVAL" || draftCalls !== 0) throw new Error("Approval waitpoint failed");
const approvalId = pending.execution.wait?.referenceId;
if (!approvalId) throw new Error("Missing canonical approval ID");
let selfApprovalBlocked = false;
try { app.approvals.approve(approvalId, requester); } catch { selfApprovalBlocked = true; }
if (!selfApprovalBlocked || draftCalls !== 0) throw new Error("Self-approval was accepted");
app.approvals.approve(approvalId, approver);
const completed = await prepared.continue(pending.execution);
if (!completed.ok || completed.execution?.run.status !== "COMPLETED" || Number(draftCalls) !== 1 || localDrafts.size !== 1) throw new Error("Approved draft did not complete");
const draftResult = completed.execution.state.values.draft as { output: { draftId: string } };

const rejectedPending = await start("run.rejected");
if (!rejectedPending.ok || !rejectedPending.execution?.wait) throw new Error("Rejection setup failed");
app.approvals.reject(rejectedPending.execution.wait.referenceId, approver);
const rejected = await prepared.continue(rejectedPending.execution);
if (rejected.ok || Number(draftCalls) !== 1 || localDrafts.size !== 1) throw new Error("Rejected proposal executed");
console.log(JSON.stringify({ example: "approved-draft", waiting: pending.execution.run.status, selfApprovalBlocked, completed: completed.execution.run.status, draft: draftResult.output, rejected: rejected.failure.code, draftCalls, externalSystemUpdated: false }));
