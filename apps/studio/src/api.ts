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
let sessionEnded: ((error: StudioApiError) => void) | undefined;
/** Called whenever the server no longer accepts this session, so that Studio stops showing what it loaded with it. */
export function onSessionEnded(listener: ((error: StudioApiError) => void) | undefined): void { sessionEnded = listener; }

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
  let body: { error?: { code?: string; message?: string }; csrfToken?: string } = {};
  try {
    if (text) body = JSON.parse(text) as typeof body;
  } catch {
    throw new StudioApiError(response.status, `The control plane returned an unreadable response (${response.status})`);
  }
  if (typeof body.csrfToken === "string") csrfToken = body.csrfToken;
  if (!response.ok) {
    const error = new StudioApiError(response.status, body.error?.message ?? `Request failed (${response.status})`, body.error?.code);
    if (response.status === 401) sessionEnded?.(error);
    throw error;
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
  signOut: () => request("/auth/logout", { method: "POST", body: JSON.stringify({}) }),
  members: () => request<{ members: StudioMember[] }>("/api/v1/studio/admin/members"),
  setMemberStatus: (actorId: string, status: "active" | "disabled") =>
    request(`/api/v1/studio/admin/members/${encodeURIComponent(actorId)}/status`, { method: "POST", body: JSON.stringify({ status }) }),
  apiKeys: () => request<{ apiKeys: StudioApiKey[] }>("/api/v1/studio/admin/api-keys"),
  createApiKey: (name: string, expiresInDays: number) =>
    request<{ key: string }>("/api/v1/studio/admin/api-keys", { method: "POST", body: JSON.stringify({ name, expiresInDays }) }),
  revokeApiKey: (keyId: string) =>
    request(`/api/v1/studio/admin/api-keys/${encodeURIComponent(keyId)}/revoke`, { method: "POST", body: JSON.stringify({}) }),
  project: () => request<StudioProject>("/api/v1/studio/project"),
  overview: () => request<StudioOverview>("/api/v1/studio/overview"),
  workflows: () => request<{ workflows: StudioWorkflow[] }>("/api/v1/studio/workflows"),
  workflow: (id: string) => request<{ workflow: StudioWorkflow }>(`/api/v1/studio/workflows/${encodeURIComponent(id)}`),
  runs: (query: string) => request<{ runs: StudioRun[] }>(`/api/v1/studio/runs${query}`),
  run: (id: string) => request<StudioRunDetail>(`/api/v1/studio/runs/${encodeURIComponent(id)}`),
  approvals: () => request<{ approvals: StudioApproval[] }>("/api/v1/studio/approvals"),
  approval: (id: string) => request<{ approval: StudioApprovalDetail }>(`/api/v1/studio/approvals/${encodeURIComponent(id)}`),
  integrations: () => request<{ liveProviderVerification: string; integrations: StudioIntegration[]; details: StudioIntegrationDetail[] }>("/api/v1/studio/integrations"),
  integration: (id: string) => request<{ integration: StudioIntegrationDetail }>(`/api/v1/studio/integrations/${encodeURIComponent(id)}`),
  packs: (query = "") => request<{ packs: StudioPackRow[] }>(`/api/v1/studio/packs${query}`),
  pack: (id: string) => request<{ pack: StudioPackDetail }>(`/api/v1/studio/packs/${encodeURIComponent(id)}`),
  companies: () => request<StudioCompanies>("/api/v1/studio/companies"),
  packReadiness: (companyId: string, packRef: string) =>
    request<{ report: StudioReadinessReport }>(`/api/v1/studio/companies/${encodeURIComponent(companyId)}/packs/${encodeURIComponent(packRef)}/readiness`),
  evaluations: () => request<{ suites: StudioEvalSuiteRow[]; diagnostic?: string }>("/api/v1/studio/evaluations"),
  evaluation: (id: string) => request<{ suite: StudioEvalSuite }>(`/api/v1/studio/evaluations/${encodeURIComponent(id)}`),
  runEvaluation: (id: string) => request<{ suite: StudioEvalSuite }>(`/api/v1/studio/evaluations/${encodeURIComponent(id)}/run`, { method: "POST", body: JSON.stringify({}) }),
  settings: () => request<StudioSettings>("/api/v1/studio/settings"),
  audit: (query = "") => request<{ events: StudioAuditEvent[]; source: string }>(`/api/v1/studio/audit${query}`),
  startRun: (workflowId: string, input: Record<string, unknown>, runId?: string) =>
    request<StudioMutationResult>(`/api/v1/studio/workflows/${encodeURIComponent(workflowId)}/runs`, {
      method: "POST",
      body: JSON.stringify({ input, ...(runId ? { runId } : {}) }),
    }),
  resumeRun: (runId: string) =>
    request<StudioMutationResult>(`/api/v1/studio/runs/${encodeURIComponent(runId)}/resume`, { method: "POST", body: JSON.stringify({}) }),
  retryExternal: (runId: string) =>
    request<StudioMutationResult>(`/api/v1/studio/runs/${encodeURIComponent(runId)}/retry-external`, { method: "POST", body: JSON.stringify({}) }),
  requestRemote: (approvalId: string) =>
    request<{ status: "sent" | "failed" }>(`/api/v1/studio/approvals/${encodeURIComponent(approvalId)}/request-remote`, { method: "POST", body: JSON.stringify({}) }),
  cancelRun: (runId: string) =>
    request<{ runId: string; cancelled: boolean }>(`/api/v1/studio/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: JSON.stringify({}) }),
  editAndApprove: (approvalId: string, expectedFingerprint: string, changes: { path: string; value: StudioFieldValue }[], reason: string) =>
    request<StudioDecisionResult>(
      `/api/v1/studio/approvals/${encodeURIComponent(approvalId)}/edit-and-approve`,
      { method: "POST", body: JSON.stringify({ expectedFingerprint, changes, reason }) },
    ),
  resolveApproval: (approvalId: string, decision: "approved" | "rejected", expectedFingerprint: string, reason?: string) =>
    request<StudioDecisionResult>(
      `/api/v1/studio/approvals/${encodeURIComponent(approvalId)}/resolve`,
      { method: "POST", body: JSON.stringify({ decision, expectedFingerprint, ...(reason ? { reason } : {}) }) },
    ),
};

export type StudioRole = "viewer" | "requester" | "reviewer" | "admin";
export interface StudioMember {
  actorId: string;
  roles: StudioRole[];
  status: "active" | "disabled";
  displayName?: string;
  email?: string;
  lastSignInAt: string;
}
export interface StudioApiKey {
  keyId: string;
  prefix: string;
  name: string;
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

export interface StudioSession {
  authenticated: true;
  boundHost?: "loopback" | "hosted-demo" | "hosted-oidc";
  /** Hosted sign-in only. */
  member?: { tenant: { id: string; name: string }; roles: StudioRole[]; displayName?: string };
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

/** The latest worker job of a Run. Absent when the project uses local files. */
export interface StudioExecution {
  runId: string;
  workflowId: string;
  kind: "start" | "resume" | "retry";
  state: "queued" | "leased" | "lease_expired" | "done" | "parked";
  attempt: number;
  retryCount: number;
  leaseEpoch: number;
  workerId?: string;
  leaseExpiresAt?: string;
  reclaimedFromWorkerId?: string;
  availableAt: string;
  lastErrorCode?: string;
  updatedAt: string;
}

export interface StudioOverview {
  execution?: StudioExecution[];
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
  /** The project's own sample input. */
  exampleInput?: Record<string, unknown>;
}

export interface StudioRun {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  status: string;
  statusSource: string;
  statusReason?: string;
  companyId?: string;
  packIdentity?: string;
  startedAt?: string;
  finishedAt?: string;
  currentNodeId?: string;
  traceAvailable?: boolean;
  traceHealth?: string;
}

export type StudioFieldValue = string | number | boolean | string[];
export type StudioEditableField = { path: string } & (
  | { type?: undefined; value: string | number | boolean; allowedValues: (string | number | boolean)[] }
  | { type: "string_list"; value: string[]; allowedValues: string[]; maxItems: number }
  | { type: "text"; value: string; format: "plain" | "markdown"; maxLength: number });
export interface StudioOutboxField { path: string; type: "choice" | "string_list" | "text"; format?: "plain" | "markdown"; current?: unknown; proposed: unknown; approved?: unknown }
export interface StudioWorkspace {
  artifacts: {
    name: string;
    contentType: string;
    content: string;
    byteSize: number;
    sha256: string;
    producer: { nodeId: string; step: number; attempt: number; revision: number; recordedAt: string };
    isProposal?: true;
  }[];
  withheld: { code: string; count: number }[];
}
/** `resumed` is present only when the Workflow allows approval to continue the Run. */
export interface StudioDecisionResult {
  approvalId: string;
  status: string;
  requestFingerprint: string;
  resolvedBy?: { id: string };
  resumed?: { status: string; failureCode: string | null };
}
export interface StudioOutbox {
  approvalId: string;
  status: string;
  proposed: unknown;
  approved?: unknown;
  changes: { path: string; proposed: unknown; approved: unknown }[];
  editable: StudioEditableField[];
  fields?: StudioOutboxField[];
  reason?: string;
  decidedBy?: string;
  decidedAt?: string;
  evidence: "pending" | "verified" | "mismatch" | "unavailable";
  channel?: string;
  autoResume?: boolean;
  resumed?: { trigger: string; by: string; at: string };
  retries?: { retry: number; by: string; at: string; basis: string }[];
  remote?: { status: "sent" | "failed"; reviewerId: string; attemptedAt: string; expiresAt: string };
}

export interface StudioRunDetail {
  workspace?: StudioWorkspace | null;
  outbox?: StudioOutbox[];
  execution?: StudioExecution | null;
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
      outcome?: { status: string; reasonCode?: string };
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
      executionCount: number;
      attemptCount: number;
      recoveryReplayCount: number;
      scheduledRetries: number;
      toolRef?: string;
      modelPolicyRef?: string;
      approvalStatus?: string;
      durationMs?: number;
      diagnostics: string[];
    }[];
    attempts?: {
      nodeId: string;
      spanId: string;
      step: number;
      attempt: number;
      status: string;
      startedAt?: string;
      durationMs?: number | null;
      toolPhysicalInvocations: number;
      modelInvocations: number;
      reasonCode?: string;
      recoveryReplay: boolean;
    }[];
    attemptsTruncated?: boolean;
    unattributedEvents?: { sequence: number; type: string; nodeId?: string }[];
    diagnostics?: { code: string; severity: string; observed: string; explanation: string; suggestedCheck: string }[];
  } | null;
  counters: { label: string; value: string }[];
  nodeTokenUsage: Record<string, string>;
  inspection: {
    trace: {
      health: string;
      eventCount: number;
      returnedEventCount: number;
      truncated: boolean;
      diagnostics: { code: string; message: string }[];
      events: {
        sequence: number;
        occurredAt: string;
        type: string;
        nodeId?: string;
        status?: string;
        reasonCode?: string;
        toolRef?: string;
        modelPolicyRef?: string;
        approvalId?: string;
      }[];
    };
    approvals: (StudioApproval & { resolvedAt?: string })[];
    evaluations: { evalProfileRef: string; status: string; executed: boolean; totalCases?: number; passedCases?: number; baselineComparisonStatus?: string }[];
    diagnostics: string[];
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
  outbox?: StudioOutbox;
  workspace?: StudioWorkspace;
  resolutionEnabled: boolean;
  resolutionBlockReason?: string;
}

export interface StudioIntegration {
  id: string;
  kind: string;
  status: string;
  note: string;
  catalog?: boolean;
  declaredByProject?: boolean;
  hostRegistered?: boolean;
  connectivityVerified?: boolean;
}

export interface StudioIntegrationDetail {
  id: string;
  identity: string;
  version: string;
  kind: string;
  purpose: string;
  capabilities: string[];
  requirements: { name: string; envNames?: string[]; note: string }[];
  catalog: boolean;
  declaredByProject: boolean;
  hostRegistered: boolean;
  adapterConformanceVerified: boolean;
  connectivityVerified: boolean;
  liveExecutionVerified: boolean;
  status: string;
  permissionClasses: string[];
  associatedWorkflows: string[];
  limitations: string[];
  operationalFailures: string[];
  documentation: string[];
  remediation: string[];
  setup: string[];
  probe: { available: false; status: string; reason: string };
}

export interface StudioPackRow {
  id: string;
  identity: string;
  name: string;
  version: string;
  category: string;
  description: string;
  outcomeClass: string;
  compatibility: string;
  verified: boolean;
}

export interface StudioPackDetail {
  summary: {
    id: string;
    version: string;
    identity: string;
    name: string;
    description: string;
    category: string;
    tags: string[];
    outcomeClass: string;
    workflow: { id: string; version: string; planFingerprint: string };
    requirements: {
      toolRefs: { id: string; version: string }[];
      modelPolicyRefs: string[];
      modelCapabilities: string[];
      integrationSlots: { slot: string; description?: string }[];
      preliminaryPermissions: string[];
      approval: { required: boolean; requiredRoleIds?: string[]; permissionClasses?: string[] };
    };
    evalProfileRef: string;
  };
  businessPurpose: string;
  limitations: string[];
  adoption: string[];
  compatibility: {
    status: string;
    verified: boolean;
    diagnostic: string;
    requirements: { category: string; name: string; requiredRef: string; status: string; diagnostic?: string; remediation?: string }[];
  };
}

export interface StudioCompanies {
  companies: { companyId: string; displayName: string; configurationFingerprint: string; enabledProofs: string[]; modelBindingRefs: string[] }[];
  compatibility: { companyId: string; packIdentity: string; status: string; verified: boolean; reasonCode?: string; diagnostic?: string }[];
  unavailableReason?: string;
}

export interface StudioReadinessReport {
  companyId: string;
  companyDisplayName?: string;
  packIdentity: string;
  workflowId: string;
  workflowVersion: string;
  status: string;
  reasonCode?: string;
  requirements: { category: string; name: string; requiredRef: string; status: string; reasonCode?: string; diagnostic?: string; remediation?: string }[];
  diagnostics: { code: string; message: string; remediation?: string }[];
  nextSteps: string[];
}

export interface StudioEvalSuiteRow {
  id: string;
  name: string;
  dataset: string;
  mode: string;
  registeredByHost: boolean;
  executed: boolean;
  provenance: string;
}

export interface StudioEvalSuite {
  suiteId: string;
  executed: boolean;
  dataset: { id: string; version: string; name?: string };
  graderNote: string;
  summary?: {
    casesTotal: number;
    expectationsMatched: number;
    expectationsMismatched: number;
    expectationErrors: number;
    expectationMatchRate: number;
    rawStatuses: { passed: number; failed: number; error: number };
  };
  cases: {
    caseId: string;
    expectation: string;
    expectedStatus: string;
    actualStatus: string;
    matched: boolean;
    categories: string[];
    reasonCodes: string[];
    expectedReasonCodes?: string[];
    graderRef: string;
    evalRef: string;
    investigation: string;
  }[];
  comparison?: {
    baselineId: string;
    baselineVersion: string;
    summary: Record<string, number>;
    findings: { caseId: string; classification: string; severity: string; reasonCodes: string[] }[];
    entries: { caseId: string; classification: string }[];
  };
  gate?: { passed: boolean; outcome: string; policy: string; hardFailures: string[] };
  provenance: string;
  limitations: string[];
}

export interface StudioSettings {
  project: {
    id: string;
    name: string;
    frameworkVersion: string | null;
    readiness: string;
    executionMode: string;
    durabilityBackend: string;
    durabilityRoot: string | null;
  };
  operations: StudioProject["operations"];
  liveProviderVerification: string;
  evidenceSources: StudioProject["inspectionSources"];
  permissionClasses: string[];
  governance: { selfApproval: string; studioAuthority: string };
  limitations: string[];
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
