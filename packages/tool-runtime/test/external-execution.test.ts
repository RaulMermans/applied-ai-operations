import { describe, expect, it } from "vitest";
import { fingerprintApprovalSubject, type ExternalExecutionAdmission } from "../src/external-gate.js";
import { executeTool } from "../src/executor.js";
import { createToolRegistry } from "../src/registry.js";
import { SUPPORTED_GRANTS, spyHandler } from "./fixtures.js";
import type { GovernedExternalActionProposal } from "@aao/contracts";

const proposal: GovernedExternalActionProposal = {
  schemaVersion: 1,
  kind: "governed_external_action",
  toolRef: { id: "crm.update_account_status", version: "1.0.0" },
  operation: "crm.update_account_status",
  target: { system: "aao.reference.crm", resourceType: "account", resourceId: "account-001" },
  arguments: { accountId: "account-001", expectedStatus: "pending", newStatus: "verified" },
  providerPreconditions: { expectedStatus: "pending" },
  providerIdempotency: "supported",
};

const spec = {
  schemaVersion: 1 as const,
  id: "crm.update_account_status",
  version: "1.0.0",
  name: "Update",
  inputSchema: { type: "object", additionalProperties: true },
  outputSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
  permissionClasses: ["external_side_effect"] as ["external_side_effect"],
};

function approvalFor(subject: GovernedExternalActionProposal, revision = 1) {
  const requestFingerprint = fingerprintApprovalSubject("run.ext", "approve", revision, subject);
  return {
    schemaVersion: 2 as const,
    approvalId: "approval.ext",
    runId: "run.ext",
    nodeId: "approve",
    requestFingerprint,
    requestedBy: { id: "user.alice", type: "user" as const },
    requiredApproverRoleIds: ["manager"],
    allowSelfApproval: false,
    status: "approved" as const,
    requestedAt: "2026-10-08T12:00:00.000Z",
    resolvedAt: "2026-10-08T12:01:00.000Z",
    resolvedBy: { id: "user.bob", type: "user" as const },
    permissionClasses: ["external_side_effect"] as ["external_side_effect"],
  };
}

function admission(overrides: Partial<ExternalExecutionAdmission> = {}): ExternalExecutionAdmission {
  const intents: unknown[] = [];
  return {
    enabled: true,
    durable: true,
    cancelled: false,
    recoveryPermitsExecution: true,
    eligibleTool: true,
    runId: "run.ext",
    workflowId: "wf.ext",
    workflowVersion: "1.0.0",
    stateRevision: 1,
    requestingPrincipal: { id: "user.alice", type: "user" },
    approvals: [approvalFor(proposal)],
    persistIntent: async (value) => { intents.push(value); },
    persistOutcome: async () => undefined,
    ...overrides,
  };
}

function world() {
  const handler = spyHandler(() => ({ ok: true, output: { ok: true } }));
  const tools = createToolRegistry();
  tools.register({
    spec,
    handler,
    idempotency: "execution_id",
    external: { operation: "crm.update_account_status", targetSystem: "aao.reference.crm", providerIdempotency: "supported" },
  });
  return { tools, handler };
}

describe("governed external executeTool", () => {
  it("refuses without host admission and never calls the handler", async () => {
    const { tools, handler } = world();
    const outcome = await executeTool({
      request: { schemaVersion: 1, toolExecutionId: "exec.1", toolRef: proposal.toolRef, input: proposal },
      tools,
      authorizationContext: { schemaVersion: 1, principal: { id: "user.alice", type: "user" }, grantedPermissionClasses: ["external_side_effect"] },
    });
    expect(!outcome.ok && outcome.failure.code).toBe("TOOL_PERMISSION_UNSUPPORTED");
    expect(handler.calls).toHaveLength(0);
  });

  it("refuses a missing Approval with zero handler calls", async () => {
    const { tools, handler } = world();
    const outcome = await executeTool({
      request: { schemaVersion: 1, toolExecutionId: "exec.1", toolRef: proposal.toolRef, input: proposal },
      tools,
      authorizationContext: { schemaVersion: 1, principal: { id: "user.alice", type: "user" }, grantedPermissionClasses: ["external_side_effect"] },
      externalExecution: admission({ approvals: [] }),
    });
    expect(!outcome.ok && outcome.failure.code).toBe("TOOL_APPROVAL_REQUIRED");
    expect(handler.calls).toHaveLength(0);
  });

  it("refuses changed arguments even when an Approval exists", async () => {
    const { tools, handler } = world();
    const changed = { ...proposal, arguments: { ...proposal.arguments, newStatus: "closed" } };
    const outcome = await executeTool({
      request: { schemaVersion: 1, toolExecutionId: "exec.1", toolRef: proposal.toolRef, input: changed },
      tools,
      authorizationContext: { schemaVersion: 1, principal: { id: "user.alice", type: "user" }, grantedPermissionClasses: ["external_side_effect"] },
      externalExecution: admission(),
    });
    expect(!outcome.ok && outcome.failure.code).toBe("TOOL_APPROVAL_BINDING_MISMATCH");
    expect(handler.calls).toHaveLength(0);
  });

  it("invokes the handler once for the exact approved action and supplies an idempotency key", async () => {
    const { tools, handler } = world();
    const outcome = await executeTool({
      request: { schemaVersion: 1, toolExecutionId: "exec.1", toolRef: proposal.toolRef, input: proposal },
      tools,
      authorizationContext: { schemaVersion: 1, principal: { id: "user.alice", type: "user" }, grantedPermissionClasses: ["external_side_effect"] },
      externalExecution: admission(),
    });
    expect(outcome.ok).toBe(true);
    expect(handler.calls).toHaveLength(1);
    expect(handler.calls[0]?.providerIdempotencyKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps destructive Tools unsupported even with admission", async () => {
    const handler = spyHandler(() => ({ ok: true, output: { ok: true } }));
    const tools = createToolRegistry();
    tools.register({ spec: { ...spec, id: "crm.delete", permissionClasses: ["destructive"] }, handler });
    const outcome = await executeTool({
      request: { schemaVersion: 1, toolExecutionId: "exec.1", toolRef: { id: "crm.delete", version: "1.0.0" }, input: {} },
      tools,
      authorizationContext: SUPPORTED_GRANTS,
      externalExecution: admission(),
    });
    expect(!outcome.ok && outcome.failure.code).toBe("TOOL_PERMISSION_UNSUPPORTED");
    expect(handler.calls).toHaveLength(0);
  });
});
