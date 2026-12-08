import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAAO, createFileDurabilityStore, defineGovernance, defineTool, defineWorkflow } from "../src/index.js";
import { alice, bob, governanceInput, testClock } from "./support.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

const proposal = {
  schemaVersion: 1 as const,
  kind: "governed_external_action" as const,
  toolRef: { id: "crm.update_account_status", version: "1.0.0" },
  operation: "crm.update_account_status",
  target: { system: "aao.reference.crm", resourceType: "account", resourceId: "account-001" },
  arguments: { accountId: "account-001", expectedStatus: "pending", newStatus: "verified" },
  providerIdempotency: "supported" as const,
};

const inputSchema = {
  type: "object",
  properties: {
    schemaVersion: { type: "number" },
    kind: { type: "string" },
    toolRef: { type: "object", properties: { id: { type: "string" }, version: { type: "string" } }, required: ["id", "version"], additionalProperties: false },
    operation: { type: "string" },
    target: { type: "object", properties: { system: { type: "string" }, resourceType: { type: "string" }, resourceId: { type: "string" } }, required: ["system", "resourceType", "resourceId"], additionalProperties: false },
    arguments: { type: "object", additionalProperties: true },
    providerPreconditions: { type: "object", additionalProperties: true },
    providerIdempotency: { type: "string" },
  },
  required: ["schemaVersion", "kind", "toolRef", "operation", "target", "arguments", "providerIdempotency"],
  additionalProperties: false,
};

describe("createAAO externalExecution", () => {
  it("refuses external execution without durability", () => {
    expect(() => createAAO({
      governance: defineGovernance(governanceInput()),
      principalForRun: () => alice,
      tools: [defineTool({
        spec: { schemaVersion: 1, id: "crm.update_account_status", version: "1.0.0", name: "Update", inputSchema, outputSchema: { type: "object", properties: { ok: { type: "boolean" }, verified: { type: "boolean" } }, required: ["ok", "verified"], additionalProperties: false }, permissionClasses: ["external_side_effect"] },
        handler: { execute: async () => ({ ok: true, output: { ok: true, verified: true } }) },
        external: { operation: "crm.update_account_status", targetSystem: "aao.reference.crm", providerIdempotency: "supported" },
      })],
      externalExecution: { enabled: true, tools: [{ id: "crm.update_account_status", version: "1.0.0" }] },
    })).toThrow(/durability/);
  });

  it("executes only the approved action through a durable Workflow", async () => {
    const root = mkdtempSync(join(tmpdir(), "aao-ext-"));
    roots.push(root);
    let calls = 0;
    const tool = defineTool({
      spec: { schemaVersion: 1, id: "crm.update_account_status", version: "1.0.0", name: "Update", inputSchema, outputSchema: { type: "object", properties: { ok: { type: "boolean" }, verified: { type: "boolean" } }, required: ["ok", "verified"], additionalProperties: false }, permissionClasses: ["external_side_effect"] },
      idempotency: "execution_id",
      external: { operation: "crm.update_account_status", targetSystem: "aao.reference.crm", providerIdempotency: "supported" },
      handler: { execute: async () => { calls += 1; return { ok: true, output: { ok: true, verified: true } }; } },
    });
    const app = createAAO({
      governance: defineGovernance(governanceInput()),
      principalForRun: () => alice,
      tools: [tool],
      clock: testClock(),
      durability: { store: createFileDurabilityStore({ root }) },
      externalExecution: { enabled: true, tools: [{ id: "crm.update_account_status", version: "1.0.0" }] },
    });
    const workflow = defineWorkflow({
      schemaVersion: 1,
      id: "ext.flow",
      version: "1.0.0",
      name: "External",
      entryNodeId: "approve",
      nodes: [
        { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"] } },
        { id: "update", kind: "tool", config: { toolRef: { id: "crm.update_account_status", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "result" } },
        { id: "done", kind: "final_output", config: {} },
      ],
      edges: [
        { sourceNodeId: "approve", targetNodeId: "update" },
        { sourceNodeId: "update", targetNodeId: "done" },
      ],
    });
    const prepared = app.prepareWorkflow(workflow);
    const waiting = await prepared.execute({ runId: "run.ext", initialState: { runId: "run.ext", revision: 0, values: { proposal } } });
    expect(waiting.execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    expect(calls).toBe(0);
    const approvalId = app.approvals.list()[0]!.approvalId;
    app.approvals.approve(approvalId, bob);
    const completed = await prepared.resume("run.ext");
    expect(completed.ok).toBe(true);
    expect(completed.execution?.run.status).toBe("COMPLETED");
    expect(calls).toBe(1);
    const again = await prepared.resume("run.ext");
    expect(again.execution?.run.status).toBe("COMPLETED");
    expect(calls).toBe(1);
  });

  it("does not let a second Tool node reuse an Approval bound to a different operation", async () => {
    const root = mkdtempSync(join(tmpdir(), "aao-ext-reuse-"));
    roots.push(root);
    const calls: string[] = [];
    const tool = defineTool({
      spec: { schemaVersion: 1, id: "crm.update_account_status", version: "1.0.0", name: "Update", inputSchema, outputSchema: { type: "object", properties: { ok: { type: "boolean" }, verified: { type: "boolean" } }, required: ["ok", "verified"], additionalProperties: false }, permissionClasses: ["external_side_effect"] },
      idempotency: "execution_id",
      external: { operation: "crm.update_account_status", targetSystem: "aao.reference.crm", providerIdempotency: "supported" },
      handler: {
        async execute({ toolExecutionId }) {
          calls.push(toolExecutionId);
          return { ok: true, output: { ok: true, verified: true } };
        },
      },
    });
    const app = createAAO({
      governance: defineGovernance(governanceInput()),
      principalForRun: () => alice,
      tools: [tool],
      clock: testClock(),
      durability: { store: createFileDurabilityStore({ root }) },
      externalExecution: { enabled: true, tools: [{ id: "crm.update_account_status", version: "1.0.0" }] },
    });
    const workflow = defineWorkflow({
      schemaVersion: 1,
      id: "ext.reuse",
      version: "1.0.0",
      name: "Reuse",
      entryNodeId: "approve",
      nodes: [
        { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"] } },
        { id: "update_a", kind: "tool", config: { toolRef: { id: "crm.update_account_status", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "resultA" } },
        { id: "update_b", kind: "tool", config: { toolRef: { id: "crm.update_account_status", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "resultB" } },
        { id: "done", kind: "final_output", config: {} },
      ],
      edges: [
        { sourceNodeId: "approve", targetNodeId: "update_a" },
        { sourceNodeId: "update_a", targetNodeId: "update_b" },
        { sourceNodeId: "update_b", targetNodeId: "done" },
      ],
    });
    const prepared = app.prepareWorkflow(workflow);
    const waiting = await prepared.execute({ runId: "run.reuse", initialState: { runId: "run.reuse", revision: 0, values: { proposal } } });
    expect(waiting.execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    app.approvals.approve(app.approvals.list()[0]!.approvalId, bob);
    const finished = await prepared.resume("run.reuse");
    expect(finished.ok).toBe(false);
    expect(calls).toHaveLength(1);
    const inspection = await app.runs.inspect("run.reuse");
    expect(inspection?.externalActions).toHaveLength(1);
    expect(inspection?.externalActions?.[0]?.outcome?.status).toBe("confirmed");
  });
});
