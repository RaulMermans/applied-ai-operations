export class StudioApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers },
    ...init,
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const body = text ? JSON.parse(text) as { error?: { code?: string; message?: string } } : {};
  if (!response.ok) {
    throw new StudioApiError(response.status, body.error?.message ?? `Request failed (${response.status})`, body.error?.code);
  }
  return body as T;
}

export const api = {
  login: (token: string) => request("/api/v1/studio/session", { method: "POST", body: JSON.stringify({ token }) }),
  session: () => request("/api/v1/studio/session"),
  logout: () => request("/api/v1/studio/session/revoke", { method: "POST" }),
  project: () => request<StudioProject>("/api/v1/studio/project"),
  overview: () => request<StudioOverview>("/api/v1/studio/overview"),
  workflows: () => request<{ workflows: StudioWorkflow[] }>("/api/v1/studio/workflows"),
  workflow: (id: string) => request<{ workflow: StudioWorkflow }>(`/api/v1/studio/workflows/${encodeURIComponent(id)}`),
  runs: (query: string) => request<{ runs: StudioRun[] }>(`/api/v1/studio/runs${query}`),
  run: (id: string) => request<StudioRunDetail>(`/api/v1/studio/runs/${encodeURIComponent(id)}`),
  approvals: () => request<{ approvals: StudioApproval[] }>("/api/v1/studio/approvals"),
  integrations: () => request<{ liveProviderVerification: string; integrations: StudioIntegration[] }>("/api/v1/studio/integrations"),
};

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

export interface StudioWorkflow {
  workflowId: string;
  version: string;
  name: string;
  planFingerprint: string;
  nodeCount: number;
  toolRefs: string[];
  modelPolicyRefs: string[];
  nodes: { id: string; kind: string; name?: string }[];
  edges: { sourceNodeId: string; targetNodeId: string }[];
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
}

export interface StudioRunDetail {
  evidenceKind: string;
  summary: StudioRun;
  durable: {
    requester?: { id: string };
    checkpoint: { checkpointId: string; sequence: number; createdAt: string };
    wait?: { approvalId: string; requestFingerprint: string };
    failure?: { code: string; message: string };
    externalActions?: {
      toolExecutionId: string;
      operation: string;
      target: { resourceId: string };
      outcome?: { status: string };
      recoveryStatus?: string;
    }[];
  } | null;
}

export interface StudioApproval {
  approvalId: string;
  runId: string;
  status: string;
  requiredApproverRoleIds: string[];
  requestedBy: { id: string };
  resolvedBy?: { id: string };
  requestFingerprint: string;
  proposalSummary?: string;
}

export interface StudioIntegration {
  id: string;
  kind: string;
  status: string;
  note: string;
}
