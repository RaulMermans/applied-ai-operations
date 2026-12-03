import { createAAO, defineGovernance, defineTool, defineWorkflow, type Principal } from "@aao/framework";

const analyst: Principal = { id: "user.analyst", type: "user" };
const outsider: Principal = { id: "user.outsider", type: "user" };
const principals = new Map<string, Principal>();
let calls = 0;

const governance = defineGovernance({
  actors: [analyst, outsider],
  roles: [{ id: "analyst", version: "1.0.0", permissionClasses: ["read_only"] }],
  bindings: [{ id: "analyst.binding", actorId: analyst.id, roleId: "analyst", status: "active" }],
  policies: [],
});
const accountLookup = defineTool({
  spec: {
    schemaVersion: 1, id: "accounts.lookup", version: "1.0.0", name: "Account lookup",
    inputSchema: { type: "object", properties: { accountId: { type: "string" } }, required: ["accountId"], additionalProperties: false },
    outputSchema: { type: "object", properties: { displayName: { type: "string" } }, required: ["displayName"], additionalProperties: false },
    permissionClasses: ["read_only"],
  },
  handler: { async execute({ input }) {
    calls++;
    return { ok: true, output: { displayName: `Account ${(input as { accountId: string }).accountId}` } };
  } },
});
export const workflow = defineWorkflow({
  schemaVersion: 1, id: "sdk.account-lookup", version: "1.0.0", name: "Account lookup", entryNodeId: "lookup",
  nodes: [
    { id: "lookup", kind: "tool", config: { toolRef: { id: "accounts.lookup", version: "1.0.0" }, inputStateKey: "request", resultStateKey: "account" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [{ sourceNodeId: "lookup", targetNodeId: "done" }],
});
const app = createAAO({
  governance, tools: [accountLookup],
  principalForRun: ({ runId }) => {
    const principal = principals.get(runId);
    if (!principal) throw new Error("Missing host identity");
    return principal;
  },
});
const prepared = app.prepareWorkflow(workflow);
const execute = (runId: string) => prepared.execute({
  runId, initialState: { runId, revision: 0, values: { request: { accountId: "acct-001" } } },
});

principals.set("run.allowed", analyst);
const allowed = await execute("run.allowed");
if (!allowed.ok || allowed.execution?.run.status !== "COMPLETED" || calls !== 1) throw new Error("Authorized lookup failed");
const account = allowed.execution.state.values.account as { output: { displayName: string } };
if (account.output.displayName !== "Account acct-001") throw new Error("Canonical lookup result missing");

principals.set("run.denied", outsider);
const denied = await execute("run.denied");
if (denied.ok || denied.failure.executorFailure?.code !== "TOOL_AUTHORIZATION_DENIED" || calls !== 1) {
  throw new Error("Unauthorized lookup was not blocked before handler invocation");
}
console.log(JSON.stringify({ example: "read-only", allowed: allowed.execution.run.status, account: account.output, denied: denied.failure.executorFailure.code, handlerCalls: calls }));
