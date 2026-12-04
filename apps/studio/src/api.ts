export class StudioApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let csrfToken: string | undefined;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(init?.body ? { "content-type": "application/json" } : {}),
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.method && init.method !== "GET" && init.method !== "HEAD" && csrfToken) {
    headers["x-aao-studio-csrf"] = csrfToken;
  }
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers,
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const body = text ? JSON.parse(text) as { error?: { code?: string; message?: string }; csrfToken?: string } : {};
  if (typeof body.csrfToken === "string") csrfToken = body.csrfToken;
  if (!response.ok) {
    throw new StudioApiError(response.status, body.error?.message ?? `Request failed (${response.status})`, body.error?.code);
  }
  return body as T;
}

export const api = {
  login: async (token: string) => {
    const session = await request<StudioSession>("/api/v1/studio/session", { method: "POST", body: JSON.stringify({ token }) });
    csrfToken = session.csrfToken;
    return session;
  },
  session: async () => {
    const session = await request<StudioSession>("/api/v1/studio/session");
    csrfToken = session.csrfToken;
    return session;
  },
  logout: () => request("/api/v1/studio/session/revoke", { method: "POST" }),
  project: () => request<StudioProject>("/api/v1/studio/project"),
  overview: () => request<StudioOverview>("/api/v1/studio/overview"),
  workflows: () => request<{ workflows: StudioWorkflow[] }>("/api/v1/studio/workflows"),
  workflow: (id: string) => request<{ workflow: StudioWorkflow }>(`/api/v1/studio/workflows/${encodeURIComponent(id)}`),
  runs: (query: string) => request<{ runs: StudioRun[] }>(`/api/v1/studio/runs${query}`),
  run: (id: string) => request<StudioRunDetail>(`/api/v1/studio/runs/${encodeURIComponent(id)}`),
  approvals: () => request<{ approvals: StudioApproval[] }>("/api/v1/studio/approvals"),
  approval: (id: string) => request<{ approval: StudioApprovalDetail }>(`/api/v1/studio/approvals/${encodeURIComponent(id)}`),
  integrations: () => request<{ liveProviderVerification: string; integrations: StudioIntegration[] }>("/api/v1/studio/integrations"),
  audit: (query = "") => request<{ events: StudioAuditEvent[]; source: string }>(`/api/v1/studio/audit${query}`),
  startRun: (workflowId: string, input: Record<string, unknown>, runId?: string) =>
    request<StudioMutationResult>(`/api/v1/studio/workflows/${encodeURIComponent(workflowId)}/runs`, {
      method: "POST",
      body: JSON.stringify({ input, ...(runId ? { runId } : {}) }),
    }),
  resumeRun: (runId: string) =>
    request<StudioMutationResult>(`/api/v1/studio/runs/${encodeURIComponent(runId)}/resume`, { method: "POST", body: JSON.stringify({}) }),
  cancelRun: (runId: string) =>
    request<{ runId: string; cancelled: boolean }>(`/api/v1/studio/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: JSON.stringify({}) }),
  resolveApproval: (approvalId: string, decision: "approved" | "rejected", expectedFingerprint: string) =>
    request<{ approvalId: string; status: string; requestFingerprint: string; resolvedBy?: { id: string } }>(
      `/api/v1/studio/approvals/${encodeURIComponent(approvalId)}/resolve`,
      { method: "POST", body: JSON.stringify({ decision, expectedFingerprint }) },
    ),
};

export interface StudioSession {
  authenticated: true;
  identity: { id: string; type: "user"; authority: "inspect" | "execute" | "review" };
  csrfToken: string;
  capabilities: { inspect: true; execute: boolean; resolveApprovals: boolean };
  expiresAt: string;
  dataClass: string;
}

export interface StudioProject {
  dataClass: string;
  evidenceKind: string;
  name: string;
  projectId: string;
  frameworkVersion: string | null;
  readiness: string;
  durabilityRoot: string | null;
  liveProviderVerification: string;
  inspectionSources: { sourceId: string; status: string; diagnostic?: string }[];
  provenance: { mode: string; label: string; description?: string };
  registeredWorkflows: { id: string; version: string; status: string; planFingerprint?: string }[];
  operations: { enabled: boolean; reason: string; requester?: { id: string; hostEntry: string }; reviewer?: { id: string; hostEntry: string } };
}

export interface StudioMetric {
  id: string;
  label: string;
  value: number | null;
  scope: string;
  unavailableReason?: string;
}

export interface StudioOverview {
  project: StudioProject;
  metrics: StudioMetric[];
  recentRuns: StudioRun[];
  pendingApprovals: StudioApproval[];
  unresolvedExternalActions: { runId: string; operation: string; resourceId: string; outcomeStatus: string }[];
  emptyGuidance?: string;
}

export interface StudioWorkflowNode {
  id: string;
  kind: string;
  name?: string;
  toolRef?: string;
  modelPolicyId?: string;
  requiredApproverRoleIds?: string[];
  permissionClasses?: string[];
}

export interface StudioWorkflow {
  workflowId: string;
  version: string;
  name: string;
  description?: string;
  planFingerprint: string;
  nodeCount: number;
  entryNodeId: string;
  terminalNodeIds: string[];
  toolRefs: string[];
  modelPolicyRefs: string[];
  requiredApproverRoleIds: string[];
  nodes: StudioWorkflowNode[];
  edges: { sourceNodeId: string; targetNodeId: string; conditional: boolean }[];
}

export interface StudioRun {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  status: string;
  statusSource: string;
  statusReason?: string;
  startedAt?: string;
  finishedAt?: string;
  currentNodeId?: string;
  traceAvailable?: boolean;
  traceHealth?: string;
}

export interface StudioRunDetail {
  evidenceKind: string;
  summary: StudioRun;
  durable: {
    requester?: { id: string };
    checkpoint: { checkpointId: string; sequence: number; createdAt: string };
    wait?: { approvalId: string; requestFingerprint: string; nodeId?: string };
    failure?: { code: string; message: string };
    externalActions?: {
      toolExecutionId: string;
      toolRef?: { id: string; version: string };
      operation: string;
      target: { resourceId: string; system?: string; resourceType?: string };
      approvalId?: string;
      intentStatus?: string;
      providerInvocationState?: string;
      outcome?: { status: string };
      recoveryStatus?: string;
      failureReason?: string;
    }[];
  } | null;
  advanced: {
    evidenceHealth?: string;
    nodes?: {
      nodeId: string;
      nodeKind: string;
      status: string;
      planned: boolean;
      executed: boolean;
      attemptCount: number;
      recoveryReplayCount: number;
      durationMs?: number;
      tokenUsage?: { input?: number | null; output?: number | null };
      diagnostics: string[];
    }[];
    attempts?: { nodeId: string; attempt: number; status: string; startedAt?: string; durationMs?: number | null }[];
    diagnostics?: { code: string; observed: string }[];
  } | null;
  operations: { operationId: string; nodeId: string; kind: string; step: number; attempt: number; status: string; startedAt: string; completedAt?: string; outcome?: string }[];
  workflow: StudioWorkflow | null;
}

export interface StudioApproval {
  approvalId: string;
  runId: string;
  nodeId: string;
  status: string;
  requiredApproverRoleIds: string[];
  permissionClasses?: string[];
  allowSelfApproval?: boolean;
  requestedBy: { id: string };
  resolvedBy?: { id: string };
  requestFingerprint: string;
  proposalSummary?: string;
  associatedWorkflowId?: string;
}

export interface StudioApprovalDetail extends StudioApproval {
  subjectAvailable: boolean;
  subject?: {
    operation?: string;
    toolRef?: { id: string; version: string };
    target?: { system: string; resourceType: string; resourceId: string };
    arguments?: Record<string, unknown>;
    providerPreconditions?: Record<string, unknown>;
  };
  diff?: { before: unknown; after: unknown };
  resolutionEnabled: boolean;
  resolutionBlockReason?: string;
}

export interface StudioIntegration {
  id: string;
  kind: string;
  status: string;
  note: string;
}

export interface StudioAuditEvent {
  eventId: string;
  type: string;
  occurredAt: string;
  actor?: { id: string; type: string };
  runId?: string;
  outcome?: string;
  integrity: string;
}

export interface StudioMutationResult {
  runId: string;
  status: string;
  failureCode: string | null;
  workflow?: { id: string; version: string };
}
