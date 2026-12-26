import { existsSync, lstatSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import {
  createFileDurabilityStore,
  isStoreVersionError,
  inspectApprovalRecord,
  inspectDurableRun,
  listDurableApprovals,
  listDurableRuns,
  runCondition,
  type ApprovalScope,
  type DurabilityStore,
  type DurableApprovalInspection,
  type DurableBackend,
  type DurableCheckpoint,
  type DurableJob,
  type DurableRunInspection,
  type ExternalActionInspection,
} from "@aao/durability";
import { parseGovernedExternalActionProposal, type ApprovalRecord, type GovernedExternalActionProposal, type RunCondition, type Workflow } from "@aao/contracts";
import {
  projectAdvancedRunInspection,
  projectRunInspection,
  type AdvancedRunInspection,
} from "@aao/operator-inspection";
import { beforeAfter, loadAuditEvents, loadBackendAudit, loadBackendTrace, loadTraceEvents, proposalFromCheckpoint, redactRecord, subjectProblem } from "./evidence.js";
import { readExampleInput } from "./example-input.js";
import { projectOutbox, projectWorkspace, type StudioOutbox, type StudioWorkspace } from "./case-workspace.js";
import { inspectProject, projectFile } from "@aao/framework/project";
import {
  createOperatorInspectionService,
  mapAuthoritativeRunStatus,
  projectWorkflowSummary,
  type ApprovalSummary,
  type OperatorInspectionService,
  type OperatorInspectionSource,
  type OperatorSourceProvenance,
  type RunInspection,
  type RunSummary,
  type SourceStatusSummary,
  type WorkflowSummary,
} from "@aao/operator-inspection";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import type { StudioDataClass, StudioEvidenceKind, StudioExecution, StudioOverview, StudioProject } from "./contracts.js";
import { FRAMEWORK_PIN } from "./pin.js";
import type { StudioOperationRuntime } from "./operations.js";
import { readDelivery, type RemoteDelivery } from "../remote/ledger.js";
import type { RemoteApprovals } from "../remote/service.js";
import { createDemoStudioAggregation } from "./demo-aggregation.js";
import { projectIntegrations } from "./hub.js";

export interface StudioHostContext {
  readonly mode: "demo" | "project";
  readonly projectRoot?: string;
  readonly evalRoot?: string;
  readonly dataClass: StudioDataClass;
  readonly evidenceKind: StudioEvidenceKind;
  readonly inspection: OperatorInspectionService;
  readonly studio: StudioAggregation;
  readonly operations?: StudioOperationRuntime;
  /** Present only when the host configured remote approvals (ADR-050). */
  readonly remote?: RemoteApprovals;
  readonly allowedOrigin: string;
  readonly protectInspection: boolean;
  /** What the tenant's host sees as its environment. Without it, the process environment counts. Never send it anywhere. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

export interface StudioAggregation {
  project(): Promise<StudioProject>;
  overview(): Promise<StudioOverview>;
  workflows(): Promise<WorkflowSummary[]>;
  workflow(id: string): Promise<WorkflowSummary | undefined>;
  runs(query: { search?: string; status?: string; workflowId?: string; sort?: "updatedAt" | "createdAt" }): Promise<RunSummary[]>;
  run(id: string): Promise<StudioRunDetail | undefined>;
  /** With `pendingOnly`, the cost follows the number of open requests, not the number of Runs that ever existed. */
  approvals(query?: { pendingOnly?: boolean }): Promise<StudioApprovalRow[]>;
  approval(id: string): Promise<StudioApprovalDetail | undefined>;
  integrations(): Promise<StudioIntegrationRow[]>;
  audit(query?: { runId?: string; type?: string }): Promise<StudioAuditEvent[]>;
}

export interface StudioRunDetail {
  readonly summary: RunSummary;
  readonly durable?: DurableRunInspection;
  readonly inspection?: RunInspection;
  readonly advanced?: AdvancedRunInspection;
  readonly operations?: { operationId: string; nodeId: string; kind: string; step: number; attempt: number; status: string; startedAt: string; completedAt?: string; outcome?: string }[];
  readonly evidenceKind: StudioEvidenceKind;
  readonly workflow?: WorkflowSummary;
  readonly workspace?: StudioWorkspace;
  readonly outbox?: StudioOutbox[];
  /** The Run's latest worker job. Present only with a shared backend (ADR-051). */
  readonly execution?: StudioExecution;
  /** What the status cannot say (ADR-054). */
  readonly condition?: RunCondition;
}

export interface StudioApprovalRow extends ApprovalSummary {
  readonly proposalSummary: string;
  readonly associatedWorkflowId?: string;
}

export interface StudioApprovalDetail extends StudioApprovalRow {
  readonly subjectAvailable: boolean;
  readonly subject?: unknown;
  readonly diff?: { before: unknown; after: unknown };
  readonly outbox?: StudioOutbox;
  readonly workspace?: StudioWorkspace;
  readonly resolutionEnabled: boolean;
  readonly resolutionBlockReason?: string;
}

export interface StudioAuditEvent {
  readonly eventId: string;
  readonly type: string;
  readonly occurredAt: string;
  readonly actor?: { id: string; type: string };
  readonly runId?: string;
  readonly outcome?: string;
  readonly integrity: string;
}

export interface StudioIntegrationRow {
  readonly id: string;
  readonly kind: "tool" | "model" | "crm";
  readonly configured: boolean;
  readonly registrationVerified: boolean;
  readonly connectivityVerified: boolean;
  readonly status: "configured" | "registration_verified" | "connectivity_verified" | "not_verified" | "unavailable";
  readonly note: string;
}

function provenanceFor(mode: "demo" | "project"): OperatorSourceProvenance {
  if (mode === "demo") {
    return {
      mode: "demo",
      label: "DEMO DATA — NOT LIVE OPERATIONS",
      description: "Canonical demonstration fixtures. Not persisted project execution.",
    };
  }
  return {
    mode: "unavailable",
    label: "PERSISTED LOCAL RECORDS — NOT VERIFIED LIVE BUSINESS OPERATIONS",
    description: "Authoritative durability inspection for one trusted project root. Fixture-backed Runs are still not live provider verification.",
  };
}

function source(id: SourceStatusSummary["sourceId"], available: boolean, diagnostic?: string): SourceStatusSummary {
  return available
    ? { sourceId: id, status: "available" }
    : { sourceId: id, status: "unavailable", reasonCode: "SOURCE_NOT_CONFIGURED", diagnostic };
}

function subjectKeyOf(record: ApprovalRecord, workflow: Workflow | undefined): string {
  const node = workflow?.nodes.find((item) => item.id === record.nodeId);
  return node && node.kind === "approval" && node.config && typeof node.config === "object" && "subjectStateKey" in node.config
    ? String((node.config as { subjectStateKey: string }).subjectStateKey)
    : "proposal";
}

/** The exact subject the Approval was requested for. An edited record keeps it, because Run state then holds the approved subject. */
function subjectOf(
  record: ApprovalRecord,
  checkpoint: DurableCheckpoint | undefined,
  workflow: Workflow | undefined,
  actions: readonly { approvalId?: string; proposal?: unknown }[] | undefined,
): GovernedExternalActionProposal | undefined {
  if (record.decision?.edit) return parseGovernedExternalActionProposal(record.decision.edit.proposed);
  return proposalFromCheckpoint(checkpoint, subjectKeyOf(record, workflow))
    ?? parseGovernedExternalActionProposal(actions?.find((item) => item.approvalId === record.approvalId)?.proposal);
}

const autoResumes = (workflow: Workflow | undefined, nodeId: string): boolean =>
  (workflow?.nodes.find((item) => item.id === nodeId)?.config as { autoResumeOnApproval?: unknown } | undefined)?.autoResumeOnApproval === true;

function executionOf(job: DurableJob): StudioExecution {
  return {
    runId: job.runId,
    workflowId: job.workflowId,
    kind: job.payload.kind,
    // An expired lease means that its worker stopped answering. Any worker takes the job over next.
    state: job.state === "leased" && job.leaseExpiresAt !== undefined && Date.parse(job.leaseExpiresAt) <= Date.now() ? "lease_expired" : job.state,
    attempt: job.attempt,
    retryCount: job.retryCount,
    leaseEpoch: job.leaseEpoch,
    ...(job.workerId ? { workerId: job.workerId } : {}),
    ...(job.leaseExpiresAt ? { leaseExpiresAt: job.leaseExpiresAt } : {}),
    ...(job.reclaimedFromWorkerId ? { reclaimedFromWorkerId: job.reclaimedFromWorkerId } : {}),
    availableAt: job.availableAt,
    ...(job.lastErrorCode ? { lastErrorCode: job.lastErrorCode } : {}),
    updatedAt: job.updatedAt,
  };
}

function withRemote(delivery: RemoteDelivery | undefined, outbox: StudioOutbox): StudioOutbox {
  if (!delivery) return outbox;
  const { status, reviewerId, attemptedAt, expiresAt } = delivery;
  return { ...outbox, remote: { status, reviewerId, attemptedAt, expiresAt } };
}

function approvalSummary(record: DurableApprovalInspection): ApprovalSummary {
  return {
    approvalId: record.approvalId,
    runId: record.runId,
    nodeId: record.nodeId,
    status: record.status,
    requestFingerprint: record.requestFingerprint,
    requestedBy: record.requestedBy,
    requiredApproverRoleIds: [...record.requiredApproverRoleIds],
    permissionClasses: [...record.permissionClasses] as ApprovalSummary["permissionClasses"],
    allowSelfApproval: record.allowSelfApproval,
    requestedAt: record.requestedAt,
    ...(record.resolvedBy ? { resolvedBy: record.resolvedBy } : {}),
    ...(record.resolvedAt ? { resolvedAt: record.resolvedAt } : {}),
  };
}

function runSummaryFromDurable(view: DurableRunInspection): RunSummary {
  const status = mapAuthoritativeRunStatus(view.status);
  return {
    runId: view.runId,
    workflowId: view.workflowId,
    workflowVersion: view.workflowVersion,
    status,
    statusSource: "authoritative_runtime",
    ...(view.status === "WAITING_FOR_APPROVAL" ? { statusReason: "WAITING_FOR_APPROVAL" } : {}),
    ...(view.failure ? { statusReason: view.failure.code } : {}),
    ...(view.currentNodeId ? { currentNodeId: view.currentNodeId } : {}),
    startedAt: view.createdAt,
    ...((view.status === "COMPLETED" || view.status === "FAILED" || view.status === "CANCELLED") ? { finishedAt: view.updatedAt } : {}),
    traceAvailable: false,
    traceHealth: "unavailable",
    approvalIds: view.wait?.kind === "approval" ? [view.wait.approvalId] : [],
  };
}

const approvalRow = (item: DurableApprovalInspection, run: DurableRunInspection | undefined): StudioApprovalRow => ({
  ...approvalSummary(item),
  proposalSummary: proposalSummary(run, item),
  associatedWorkflowId: run?.workflowId,
});

function proposalSummary(run: DurableRunInspection | undefined, approval: DurableApprovalInspection): string {
  const action = run?.externalActions?.find((item) => item.approvalId === approval.approvalId);
  if (!action) {
    const classes = approval.permissionClasses.length > 0 ? approval.permissionClasses.join(", ") : "pending";
    return `${approval.nodeId} · ${classes}`;
  }
  return `${action.toolRef.id}@${action.toolRef.version} ${action.operation} → ${action.target.resourceType}/${action.target.resourceId}`;
}

function unresolved(actions: readonly ExternalActionInspection[] | undefined, runId: string) {
  return (actions ?? [])
    .filter((item) => item.outcome?.status === "unknown" || item.outcome?.status === "effect_unconfirmed" || item.recoveryStatus === "unresolved")
    .map((item) => ({
      runId,
      toolExecutionId: item.toolExecutionId,
      operation: item.operation,
      resourceId: item.target.resourceId,
      outcomeStatus: item.outcome?.status ?? "unknown",
      ...(item.recoveryStatus ? { recoveryStatus: item.recoveryStatus } : {}),
    }));
}

/** One consistent way to read a project's evidence, from local files or from the shared backend. */
interface OpenedStore {
  readonly store: DurabilityStore;
  trace(runId: string): ReturnType<typeof loadTraceEvents>;
  audit(runIds: readonly string[]): ReturnType<typeof loadAuditEvents>;
  delivery(approvalId: string): Promise<RemoteDelivery | undefined>;
  jobs(runIds?: readonly string[]): Promise<ReadonlyMap<string, DurableJob>>;
}

export function createProjectStudioAggregation(projectRoot: string, storeRootOverride?: string, backend?: DurableBackend, environment: Readonly<Record<string, string | undefined>> = process.env): StudioAggregation {
  const sdkVersion = FRAMEWORK_PIN;
  const loadCompiled = (workflowId: string): Workflow | undefined => {
    const inspected = inspectProject(projectRoot, sdkVersion, environment);
    const item = inspected.workflows.find((entry) => entry.id === workflowId);
    if (!item) return undefined;
    try {
      const file = projectFile(projectRoot, item.source);
      const format = extname(file) === ".json" ? "json" : "yaml";
      const compiled = compileWorkflowSource(readFileSync(file, "utf8"), format);
      return compiled.ok ? compiled.plan.workflow : undefined;
    } catch {
      return undefined;
    }
  };
  const loadWorkflows = (): WorkflowSummary[] => {
    const inspected = inspectProject(projectRoot, sdkVersion, environment);
    if (!inspected.manifest) return [];
    const out: WorkflowSummary[] = [];
    for (const item of inspected.workflows) {
      try {
        const file = projectFile(projectRoot, item.source);
        const format = extname(file) === ".json" ? "json" : "yaml";
        const compiled = compileWorkflowSource(readFileSync(file, "utf8"), format);
        if (!compiled.ok) continue;
        out.push(projectWorkflowSummary(compiled.plan.workflow, item.planFingerprint ? { expectedPlanFingerprint: item.planFingerprint } : undefined));
      } catch {
        continue;
      }
    }
    return out;
  };

  const openStore = async (scope?: ApprovalScope): Promise<OpenedStore | undefined> => {
    if (backend) {
      // Rejects if the database is away. An empty answer would look like "nothing waits for you".
      return {
        store: await backend.snapshot(scope),
        trace: (runId) => loadBackendTrace(backend, runId),
        audit: (runIds) => loadBackendAudit(backend, runIds),
        delivery: async (approvalId) => (await backend.remote.readDeliveries(approvalId))[0],
        jobs: (runIds) => backend.queue.latest(runIds),
      };
    }
    const inspected = inspectProject(projectRoot, sdkVersion, environment);
    const relative = inspected.manifest?.durability?.store.root;
    if (!relative && !storeRootOverride) return undefined;
    try {
      const absolute = storeRootOverride ?? projectFile(projectRoot, relative!);
      if (!existsSync(absolute) || !lstatSync(absolute).isDirectory()) return undefined;
      return {
        store: createFileDurabilityStore({ root: absolute, access: "readonly" as const }),
        trace: (runId) => loadTraceEvents(absolute, runId),
        audit: (runIds) => loadAuditEvents(absolute, runIds),
        delivery: async (approvalId) => readDelivery(absolute, approvalId),
        jobs: async () => new Map(),
      };
    } catch (error) {
      // An upgraded store must not look like an empty one.
      if (isStoreVersionError(error)) throw error;
      return undefined;
    }
  };

  /** For the pages that say themselves that the store is not available. */
  const openIfReachable = () => openStore().catch((error: unknown) => {
    if (isStoreVersionError(error)) throw error;
    return undefined;
  });

  return {
    async project() {
      const inspected = inspectProject(projectRoot, sdkVersion, environment);
      const opened = await openIfReachable();
      const workflowSource = inspected.manifest !== undefined;
      const runSource = opened !== undefined;
      const missing = backend ? "The durable backend is not reachable." : undefined;
      return {
        readOnly: true,
        dataClass: "persisted_local",
        evidenceKind: "persisted_local_record",
        name: inspected.manifest?.displayName ?? "Unreadable project",
        projectId: inspected.manifest?.id ?? "unavailable",
        frameworkVersion: inspected.manifest?.framework.version ?? null,
        readiness: inspected.status,
        durabilityRoot: backend ? null : inspected.manifest?.durability?.store.root ?? null,
        durabilityBackend: backend ? backend.kind : inspected.manifest?.durability?.store.root ? "file" : "none",
        registeredWorkflows: (inspected.workflows ?? []).map((item) => ({
          id: item.id,
          version: item.version,
          source: item.source,
          status: item.status,
          ...(item.planFingerprint ? { planFingerprint: item.planFingerprint } : {}),
        })),
        inspectionSources: [
          source("workflows", workflowSource),
          source("runs", runSource, runSource ? undefined : missing ?? "Declared durability root is missing or unreadable."),
          source("approvals", runSource, runSource ? undefined : missing ?? "Approval inspection requires the project durability store."),
          source("traces", runSource, runSource ? "Trace events are read from the project Trace store when present; missing traces are not fabricated." : missing ?? "No durability root is configured."),
          source("evaluations", true, "Evaluation Lab inspects version-controlled evals/ and optional Studio-executed offline suites."),
          source("companies", false, "This project is not a CompanyManifest host."),
          source("capabilityPacks", true, "Canonical catalog is available. READY requires trusted registration evidence."),
          source("packCompatibility", false, "No ProofRegistrationSnapshot is attached to this project."),
        ],
        provenance: provenanceFor("project"),
        liveProviderVerification: "NOT_VERIFIED",
        operations: { enabled: false, reason: "Operational capability is attached at process start, not inferred from inspection." },
      };
    },
    async overview() {
      const project = await this.project();
      const opened = await openIfReachable();
      const runs = opened ? await listDurableRuns(opened.store) : undefined;
      const approvals = opened ? listDurableApprovals(opened.store) : undefined;
      const jobs = opened && backend ? [...(await opened.jobs()).values()].map(executionOf) : undefined;
      const inState = (...states: StudioExecution["state"][]) => jobs!.filter((job) => states.includes(job.state)).length;
      const metric = (id: string, label: string, value: number | null, scope: string, unavailableReason?: string) => ({
        id,
        label,
        value,
        scope,
        ...(unavailableReason ? { unavailableReason } : {}),
      });
      const known = runs ? runs.length : null;
      const completed = runs ? runs.filter((item) => item.status === "COMPLETED").length : null;
      const failed = runs ? runs.filter((item) => item.status === "FAILED").length : null;
      const pending = approvals ? approvals.filter((item) => item.status === "pending").length : null;
      const unresolvedActions = runs ? runs.flatMap((item) => unresolved(item.externalActions, item.runId)) : [];
      return {
        project,
        metrics: [
          metric("knownRuns", "Known Runs", known, "All persisted Runs in the configured durability root", known === null ? "Durability store unavailable" : undefined),
          metric("completedRuns", "Completed", completed, "Persisted Runs with authoritative COMPLETED status", completed === null ? "Durability store unavailable" : undefined),
          metric("failedRuns", "Failed", failed, "Persisted Runs with authoritative FAILED status", failed === null ? "Durability store unavailable" : undefined),
          metric("pendingApprovals", "Pending Approvals", pending, "Durable Approval records currently pending", pending === null ? "Durability store unavailable" : undefined),
          metric("unresolvedExternal", "Unresolved external actions", runs ? unresolvedActions.length : null, "Journaled outcomes that are unknown or unconfirmed", runs ? undefined : "Durability store unavailable"),
          ...(jobs ? [
            metric("queuedJobs", "Queued for a worker", inState("queued", "lease_expired"), "Runs that wait for a worker, or for their next retry"),
            metric("leasedJobs", "Running on a worker", inState("leased"), "Runs that a worker holds now"),
            metric("parkedJobs", "Parked", inState("parked"), "Runs that no worker continues by itself. A person must look at them"),
          ] : []),
        ],
        ...(jobs ? { execution: jobs.filter((job) => job.state !== "done").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 25) } : {}),
        recentRuns: runs ? runs.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 25).map(runSummaryFromDurable) : [],
        pendingApprovals: approvals ? approvals.filter((item) => item.status === "pending").map((item) => approvalSummary(item)) : [],
        unresolvedExternalActions: unresolvedActions,
        ...(known === 0 && !jobs?.length
          ? backend ? { emptyGuidance: "No persisted Runs. Open Workflows and start one. A worker process must be running to execute it." } : { emptyGuidance: "No persisted Runs. From the project directory run: aao run <workflow-id> --input <file> --host <entry> --trust-host" }
          : {}),
      };
    },
    async workflows() {
      return loadWorkflows();
    },
    async workflow(id) {
      const found = loadWorkflows().find((item) => item.workflowId === id);
      const exampleInput = found ? readExampleInput(projectRoot) : undefined;
      return found && exampleInput ? { ...found, exampleInput } : found;
    },
    async runs(query) {
      const opened = await openStore();
      if (!opened) return [];
      let items = (await listDurableRuns(opened.store)).map(runSummaryFromDurable);
      if (query.search) {
        const needle = query.search.toLowerCase();
        items = items.filter((item) => item.runId.toLowerCase().includes(needle));
      }
      if (query.status) items = items.filter((item) => item.status === query.status);
      if (query.workflowId) items = items.filter((item) => item.workflowId === query.workflowId);
      const order = query.sort === "createdAt" ? "startedAt" : "finishedAt";
      items.sort((a, b) => (b[order] ?? b.startedAt ?? "").localeCompare(a[order] ?? a.startedAt ?? ""));
      return items.slice(0, 100);
    },
    async run(id) {
      const opened = await openStore({ runId: id });
      if (!opened) return undefined;
      const durable = await inspectDurableRun(opened.store, id);
      const job = (await opened.jobs([id])).get(id);
      if (!durable) {
        // Accepted and queued, but no worker has started it yet. There is a job and no Run state, so no status is claimed.
        return job ? {
          summary: { runId: id, workflowId: job.workflowId, workflowVersion: job.workflowVersion, status: "UNKNOWN", statusSource: "unavailable", statusReason: job.state === "parked" ? "START_PARKED" : "QUEUED_TO_START", traceAvailable: false, traceHealth: "unavailable", approvalIds: [] },
          operations: [],
          evidenceKind: "persisted_local_record",
          execution: executionOf(job),
          ...(loadWorkflows().find((item) => item.workflowId === job.workflowId) ? { workflow: loadWorkflows().find((item) => item.workflowId === job.workflowId) } : {}),
        } : undefined;
      }
      const compiled = loadCompiled(durable.workflowId);
      const checkpoint = await opened.store.getLatestCheckpoint(id);
      const ledger = await opened.store.getOperationsForRun(id);
      const operations = ledger.map((item) => ({
        operationId: item.operationId,
        nodeId: item.nodeId,
        kind: item.kind,
        step: item.step,
        attempt: item.attempt,
        status: item.status,
        startedAt: item.startedAt,
        ...(item.completedAt ? { completedAt: item.completedAt } : {}),
        ...(item.outcome ? { outcome: item.outcome.kind === "failure" ? item.outcome.code : item.outcome.kind } : {}),
      }));
      const trace = await opened.trace(id);
      const summary: RunSummary = {
        ...runSummaryFromDurable(durable),
        traceAvailable: trace.health === "healthy",
        traceHealth: trace.health === "healthy" ? "healthy" : trace.health === "corrupt" ? "corrupt" : "unavailable",
      };
      const records = (opened.store.approvals.list?.() ?? []).filter((item) => item.runId === id);
      const audit = await opened.audit([id]);
      const actions = await opened.store.listExternalActions?.(id);
      const deliveries = new Map(await Promise.all(records.map(async (record) => [record.approvalId, await opened.delivery(record.approvalId)] as const)));
      const proposals: unknown[] = [];
      const outbox = records.flatMap((record) => {
        const subject = subjectOf(record, checkpoint, compiled, actions);
        proposals.push(record.decision?.edit?.proposed ?? subject ?? null);
        return subject ? [withRemote(deliveries.get(record.approvalId), projectOutbox(record, subject, audit, autoResumes(compiled, record.nodeId)))] : [];
      });
      const workspace = projectWorkspace(checkpoint, ledger, proposals);
      const evidence = {
        runId: id,
        authoritativeRun: checkpoint?.executionSnapshot.run,
        ...(trace.events ? { traceEvents: trace.events } : {}),
        approvalRecords: records,
        ...(compiled ? { workflow: compiled } : {}),
      };
      let advanced: AdvancedRunInspection | undefined;
      let inspection: RunInspection | undefined;
      try {
        inspection = projectRunInspection(evidence, provenanceFor("project"));
        advanced = projectAdvancedRunInspection(evidence, provenanceFor("project"));
      } catch {
        // Missing or invalid evidence stays absent; it is never reconstructed.
      }
      const condition = runCondition(durable, job);
      return {
        summary,
        durable,
        inspection,
        advanced,
        operations,
        evidenceKind: "persisted_local_record",
        ...(job ? { execution: executionOf(job) } : {}),
        ...(condition ? { condition } : {}),
        ...(workspace ? { workspace } : {}),
        ...(outbox.length > 0 ? { outbox } : {}),
        ...(compiled && loadWorkflows().find((item) => item.workflowId === durable.workflowId)
          ? { workflow: loadWorkflows().find((item) => item.workflowId === durable.workflowId) }
          : {}),
      };
    },
    async approvals({ pendingOnly = false } = {}) {
      const opened = await openStore(pendingOnly ? { status: "pending" } : undefined);
      if (!opened) return [];
      const items = listDurableApprovals(opened.store).filter((item) => !pendingOnly || item.status === "pending");
      const runs = pendingOnly ? await Promise.all([...new Set(items.map((item) => item.runId))].map((runId) => inspectDurableRun(opened.store, runId))) : await listDurableRuns(opened.store);
      const byRun = new Map(runs.flatMap((item) => (item ? [[item.runId, item]] : [])));
      return items.map((item) => approvalRow(item, byRun.get(item.runId)));
    },
    async approval(id) {
      const opened = await openStore({ approvalId: id });
      const record = opened?.store.approvals.get(id);
      if (!opened || !record) return undefined;
      const row = approvalRow(inspectApprovalRecord(record), await inspectDurableRun(opened.store, record.runId));
      const checkpoint = await opened.store.getLatestCheckpoint(row.runId);
      const compiled = loadCompiled(row.associatedWorkflowId ?? "");
      const actions = await opened.store.listExternalActions?.(row.runId);
      const proposal = record ? subjectOf(record, checkpoint, compiled, actions) : undefined;
      const outbox = record && proposal ? withRemote(await opened.delivery(id), projectOutbox(record, proposal, await opened.audit([row.runId]), autoResumes(compiled, record.nodeId))) : undefined;
      const workspace = projectWorkspace(checkpoint, await opened.store.getOperationsForRun(row.runId), [record?.decision?.edit?.proposed ?? proposal ?? null]);
      const subjectAvailable = proposal !== undefined;
      return {
        ...row,
        subjectAvailable,
        ...(proposal ? { subject: redactRecord(proposal), diff: beforeAfter(parseGovernedExternalActionProposal(record?.decision?.edit?.approved) ?? proposal, outbox?.fields ?? []) } : {}),
        ...(outbox ? { outbox } : {}),
        ...(workspace ? { workspace } : {}),
        resolutionEnabled: subjectAvailable && row.status === "pending" && record !== undefined,
        ...(subjectAvailable ? {} : { resolutionBlockReason: subjectProblem(checkpoint, record && subjectKeyOf(record, compiled)) }),
      };
    },
    async audit(query) {
      const opened = await openStore();
      if (!opened) return [];
      const ids = query?.runId ? [query.runId] : await opened.store.listRunIds();
      const loaded = await opened.audit(ids);
      return loaded.events
        .filter((event) => !query?.type || event.type === query.type)
        .map((event) => ({
          eventId: event.eventId,
          type: event.type,
          occurredAt: event.occurredAt,
          actor: { id: event.actor.id, type: event.actor.type },
          runId: event.runId,
          outcome: event.outcome,
          integrity: loaded.integrity,
        }));
    },
    async integrations() {
      return projectIntegrations(projectRoot, false, environment).map((item) => ({
        id: item.id,
        kind: item.kind === "crm" || item.kind === "model" || item.kind === "tool" ? item.kind : "tool",
        configured: item.declaredByProject,
        registrationVerified: item.hostRegistered,
        connectivityVerified: item.connectivityVerified,
        status: item.status === "registered" ? "registration_verified" : item.status === "unavailable" ? "unavailable" : "not_verified",
        note: item.hostRegistered
          ? "Trusted host compiled plan references this integration. Connectivity remains NOT_VERIFIED."
          : item.declaredByProject
            ? "Declared on the project manifest. Declaration is not registration or connectivity."
            : "Catalog entry. Not declared by this project.",
      }));
    },
  };
}

export function createProjectInspectionSource(projectRoot: string, storeRootOverride?: string, backend?: DurableBackend, environment?: Readonly<Record<string, string | undefined>>): OperatorInspectionSource {
  const aggregation = createProjectStudioAggregation(projectRoot, storeRootOverride, backend, environment);
  return {
    getProvenance: async () => provenanceFor("project"),
    getSourceStatuses: async () => (await aggregation.project()).inspectionSources,
    listWorkflows: () => aggregation.workflows(),
    listKnownRuns: async () => aggregation.runs({}),
    getRunInspection: async (runId: string) => {
      const detail = await aggregation.run(runId);
      if (!detail) return undefined;
      return {
        provenance: provenanceFor("project"),
        summary: detail.summary,
        trace: {
          runId,
          health: detail.summary.traceHealth,
          eventCount: detail.summary.traceEventCount ?? 0,
          returnedEventCount: 0,
          truncated: false,
          diagnostics: detail.summary.traceHealth === "unavailable"
            ? [{ code: "TRACE_UNAVAILABLE", message: "No Trace events were recorded for this Run." }]
            : [],
          events: [],
        },
        approvals: (await aggregation.approvals()).filter((item) => item.runId === runId),
        evaluations: [],
        diagnostics: detail.durable?.failure ? [`${detail.durable.failure.code}: ${detail.durable.failure.message}`] : [],
      };
    },
    listKnownApprovals: async () => aggregation.approvals(),
    getApprovalSummary: async (approvalId: string) => (await aggregation.approvals()).find((item) => item.approvalId === approvalId),
    getAdvancedRunInspection: async (runId: string) => {
      const detail = await aggregation.run(runId);
      return detail?.advanced;
    },
  };
}

export function createStudioHost(options: {
  mode: "demo" | "project";
  projectRoot?: string;
  storeRoot?: string;
  evalRoot?: string;
  inspectionSource: OperatorInspectionSource;
  operations?: StudioOperationRuntime;
  remote?: RemoteApprovals;
  allowedOrigin?: string;
  environment?: Readonly<Record<string, string | undefined>>;
}): StudioHostContext {
  const allowedOrigin = options.allowedOrigin ?? "http://127.0.0.1:4000";
  const inspection = createOperatorInspectionService(options.inspectionSource);
  if (options.mode === "project" && options.projectRoot) {
    return {
      mode: "project",
      projectRoot: options.projectRoot,
      evalRoot: options.evalRoot,
      dataClass: "persisted_local",
      evidenceKind: "persisted_local_record",
      inspection,
      studio: createProjectStudioAggregation(options.projectRoot, options.storeRoot, options.operations?.backend, options.environment),
      operations: options.operations,
      ...(options.remote ? { remote: options.remote } : {}),
      allowedOrigin,
      protectInspection: true,
      ...(options.environment ? { environment: options.environment } : {}),
    };
  }
  return {
    mode: "demo",
    evalRoot: options.evalRoot,
    dataClass: "demonstration",
    evidenceKind: "demonstration_fixture",
    inspection,
    studio: createDemoStudioAggregation(inspection),
    operations: options.operations,
    allowedOrigin,
    protectInspection: false,
  };
}
