import { vi } from "vitest";
import type { StudioApprovalDetail, StudioProject, StudioRunDetail, StudioSession, StudioWorkflow } from "../src/api";

/** Responses keyed by `METHOD /path`. A function is re-evaluated per call; an unlisted route fails the test loudly. */
export type Routes = Record<string, unknown | ((init?: RequestInit) => unknown)>;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
export const failure = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

/** Replaces only the network. Components go through the real `api.ts`. */
export function stubFetch(routes: Routes) {
  const calls: { key: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${input.replace("/api/v1/studio", "")}`;
    calls.push({ key, init });
    if (!(key in routes)) throw new Error(`Unexpected request: ${key}`);
    const route = routes[key];
    const value = await (typeof route === "function" ? (route as (init?: RequestInit) => unknown)(init) : route);
    return value instanceof Response ? value.clone() : json(value);
  });
  return calls;
}

export const workflow: StudioWorkflow = {
  workflowId: "crm.update", version: "1.0.0", name: "CRM update", planFingerprint: "a".repeat(64), nodeCount: 3, entryNodeId: "lookup",
  terminalNodeIds: ["write"], toolRefs: ["crm.lookup@1.0.0", "crm.write@1.0.0"], modelPolicyRefs: [], requiredApproverRoleIds: ["crm_reviewer"],
  nodes: [
    { id: "lookup", kind: "tool", name: "Lookup", toolRef: "crm.lookup@1.0.0", permissionClasses: ["read_only"] },
    { id: "review", kind: "approval", name: "Review", requiredApproverRoleIds: ["crm_reviewer"] },
    { id: "write", kind: "tool", name: "Write", toolRef: "crm.write@1.0.0", permissionClasses: ["external_side_effect"] },
  ],
  edges: [{ sourceNodeId: "lookup", targetNodeId: "review", conditional: false }, { sourceNodeId: "review", targetNodeId: "write", conditional: false }],
};

type AdvancedNode = NonNullable<NonNullable<StudioRunDetail["advanced"]>["nodes"]>[number];
const node = (nodeId: string, over: Partial<AdvancedNode> = {}): AdvancedNode => ({
  nodeId, nodeKind: "tool", planned: true, executed: false, status: "NOT OBSERVED", executionCount: 0, attemptCount: 0,
  recoveryReplayCount: 0, scheduledRetries: 0, diagnostics: [], ...over,
} as AdvancedNode);

export function runDetail(over: Partial<StudioRunDetail> = {}): StudioRunDetail {
  return {
    evidenceKind: "persisted_local_record",
    summary: {
      runId: "run.1", workflowId: "crm.update", workflowVersion: "1.0.0", status: "RUNNING", statusSource: "authoritative_runtime",
      currentNodeId: "lookup", traceHealth: "healthy", startedAt: "2026-01-01T00:00:00.000Z",
    },
    workflow,
    operations: [],
    durable: null,
    advanced: {
      evidenceHealth: "healthy",
      nodes: [
        node("lookup", { executed: true, status: "OBSERVED_FAILED", executionCount: 1, attemptCount: 2, scheduledRetries: 1, toolRef: "crm.lookup@1.0.0", durationMs: 420, diagnostics: ["Provider timed out once."] }),
        node("review", { nodeKind: "approval" }),
        node("write"),
      ],
      attempts: [
        { nodeId: "lookup", spanId: "s1", step: 1, attempt: 1, status: "retried", durationMs: 300, toolPhysicalInvocations: 1, modelInvocations: 0, reasonCode: "PROVIDER_TIMEOUT", recoveryReplay: false },
        { nodeId: "lookup", spanId: "s2", step: 1, attempt: 2, status: "started", durationMs: null, toolPhysicalInvocations: 1, modelInvocations: 0, recoveryReplay: true },
      ],
      unattributedEvents: [],
      diagnostics: [{ code: "RETRIES_OBSERVED", severity: "info", observed: "Two attempts.", explanation: "Scheduled retry.", suggestedCheck: "Check provider timeouts." }],
    },
    counters: [{ label: "Node Attempts", value: "2" }],
    nodeTokenUsage: { lookup: "PARTIAL (120 known tokens)" },
    inspection: null,
    ...over,
  } as StudioRunDetail;
}

export function approval(over: Partial<StudioApprovalDetail> = {}): StudioApprovalDetail {
  return {
    approvalId: "approval.1", runId: "run.1", nodeId: "review", status: "pending", requiredApproverRoleIds: ["crm_reviewer"],
    permissionClasses: ["external_side_effect"], allowSelfApproval: false, requestedBy: { id: "analyst" }, requestFingerprint: "f".repeat(64),
    proposalSummary: "Update account tier", subjectAvailable: true, resolutionEnabled: true,
    subject: { operation: "update", target: { system: "crm", resourceType: "Account", resourceId: "acct-1" } },
    diff: { before: { tier: "B" }, after: { tier: "A" } },
    ...over,
  };
}

export function session(over: Partial<StudioSession> = {}): StudioSession {
  return {
    authenticated: true, boundHost: "loopback", identity: { id: "local.studio.viewer", type: "user", authority: "inspect" }, csrfToken: "csrf-1",
    capabilities: { inspect: true, execute: false, resolveApprovals: false }, expiresAt: "2099-01-01T00:00:00.000Z", dataClass: "persisted_local_record", ...over,
  };
}

export const project: StudioProject = {
  dataClass: "persisted_local_record", evidenceKind: "persisted_local_record", name: "Qualified accounts", projectId: "p1", frameworkVersion: "0.1.0",
  readiness: "ready", durabilityRoot: null, liveProviderVerification: "not_performed", inspectionSources: [],
  provenance: { mode: "local", label: "LOCAL PROJECT RECORDS" }, registeredWorkflows: [], operations: { enabled: false, reason: "inspection only" },
};
