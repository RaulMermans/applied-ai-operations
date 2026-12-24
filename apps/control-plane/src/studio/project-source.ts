import { existsSync, lstatSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import {
  createFileDurabilityStore,
  inspectDurableRun,
  listDurableApprovals,
  listDurableRuns,
  type DurableApprovalInspection,
  type DurableRunInspection,
  type ExternalActionInspection,
} from "@aao/durability";
import { parseGovernedExternalActionProposal, type Workflow } from "@aao/contracts";
import {
  projectAdvancedRunInspection,
  projectRunInspection,
  type AdvancedRunInspection,
} from "@aao/operator-inspection";
import { beforeAfter, loadAuditEvents, loadTraceEvents, proposalFromCheckpoint, redactRecord } from "./evidence.js";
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
import type { StudioDataClass, StudioEvidenceKind, StudioOverview, StudioProject } from "./contracts.js";
import { FRAMEWORK_PIN } from "./pin.js";
import type { StudioOperationRuntime } from "./operations.js";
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
  readonly allowedOrigin: string;
  readonly protectInspection: boolean;
}

export interface StudioAggregation {
  project(): Promise<StudioProject>;
  overview(): Promise<StudioOverview>;
  workflows(): Promise<WorkflowSummary[]>;
  workflow(id: string): Promise<WorkflowSummary | undefined>;
  runs(query: { search?: string; status?: string; workflowId?: string; sort?: "updatedAt" | "createdAt" }): Promise<RunSummary[]>;
  run(id: string): Promise<StudioRunDetail | undefined>;
  approvals(): Promise<StudioApprovalRow[]>;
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
}

export interface StudioApprovalRow extends ApprovalSummary {
  readonly proposalSummary: string;
  readonly associatedWorkflowId?: string;
}

export interface StudioApprovalDetail extends StudioApprovalRow {
  readonly subjectAvailable: boolean;
  readonly subject?: unknown;
  readonly diff?: { before: unknown; after: unknown };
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

export function createProjectStudioAggregation(projectRoot: string, storeRootOverride?: string): StudioAggregation {
  const sdkVersion = FRAMEWORK_PIN;
  const loadCompiled = (workflowId: string): Workflow | undefined => {
    const inspected = inspectProject(projectRoot, sdkVersion);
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
    const inspected = inspectProject(projectRoot, sdkVersion);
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

  const openStore = () => {
    const inspected = inspectProject(projectRoot, sdkVersion);
    const relative = inspected.manifest?.durability?.store.root;
    if (!relative && !storeRootOverride) return undefined;
    try {
      const absolute = storeRootOverride ?? projectFile(projectRoot, relative!);
      if (!existsSync(absolute) || !lstatSync(absolute).isDirectory()) return undefined;
      return { store: createFileDurabilityStore({ root: absolute, access: "readonly" as const }), durabilityRoot: relative, durabilityAbsolute: absolute, inspected };
    } catch {
      return { store: undefined, durabilityRoot: relative, durabilityAbsolute: undefined, inspected };
    }
  };

  return {
    async project() {
      const inspected = inspectProject(projectRoot, sdkVersion);
      const opened = openStore();
      const workflowSource = inspected.manifest !== undefined;
      const runSource = opened?.store !== undefined;
      return {
        readOnly: true,
        dataClass: "persisted_local",
        evidenceKind: "persisted_local_record",
        name: inspected.manifest?.displayName ?? "Unreadable project",
        projectId: inspected.manifest?.id ?? "unavailable",
        frameworkVersion: inspected.manifest?.framework.version ?? null,
        readiness: inspected.status,
        durabilityRoot: inspected.manifest?.durability?.store.root ?? null,
        registeredWorkflows: (inspected.workflows ?? []).map((item) => ({
          id: item.id,
          version: item.version,
          source: item.source,
          status: item.status,
          ...(item.planFingerprint ? { planFingerprint: item.planFingerprint } : {}),
        })),
        inspectionSources: [
          source("workflows", workflowSource),
          source("runs", runSource, runSource ? undefined : "Declared durability root is missing or unreadable."),
          source("approvals", runSource, runSource ? undefined : "Approval inspection requires the project durability store."),
          source("traces", opened?.store !== undefined, opened?.store ? "Trace events are read from the project Trace store when present; missing traces are not fabricated." : "No durability root is configured."),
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
      const opened = openStore();
      const runs = opened?.store ? await listDurableRuns(opened.store) : undefined;
      const approvals = opened?.store ? listDurableApprovals(opened.store) : undefined;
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
        ],
        recentRuns: runs ? runs.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 25).map(runSummaryFromDurable) : [],
        pendingApprovals: approvals ? approvals.filter((item) => item.status === "pending").map((item) => approvalSummary(item)) : [],
        unresolvedExternalActions: unresolvedActions,
        ...(known === 0
          ? { emptyGuidance: "No persisted Runs. From the project directory run: aao run <workflow-id> --input <file> --host <entry> --trust-host" }
          : {}),
      };
    },
    async workflows() {
      return loadWorkflows();
    },
    async workflow(id) {
      return loadWorkflows().find((item) => item.workflowId === id);
    },
    async runs(query) {
      const opened = openStore();
      if (!opened?.store) return [];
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
      const opened = openStore();
      if (!opened?.store) return undefined;
      const durable = await inspectDurableRun(opened.store, id);
      if (!durable) return undefined;
      const compiled = loadCompiled(durable.workflowId);
      const checkpoint = await opened.store.getLatestCheckpoint(id);
      const operations = (await opened.store.getOperationsForRun(id)).map((item) => ({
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
      const trace = await loadTraceEvents(opened.durabilityAbsolute, id);
      const summary: RunSummary = {
        ...runSummaryFromDurable(durable),
        traceAvailable: trace.health === "healthy",
        traceHealth: trace.health === "healthy" ? "healthy" : trace.health === "corrupt" ? "corrupt" : "unavailable",
      };
      const evidence = {
        runId: id,
        authoritativeRun: checkpoint?.executionSnapshot.run,
        ...(trace.events ? { traceEvents: trace.events } : {}),
        approvalRecords: (opened.store.approvals.list?.() ?? []).filter((item) => item.runId === id),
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
      return {
        summary,
        durable,
        inspection,
        advanced,
        operations,
        evidenceKind: "persisted_local_record",
        ...(compiled && loadWorkflows().find((item) => item.workflowId === durable.workflowId)
          ? { workflow: loadWorkflows().find((item) => item.workflowId === durable.workflowId) }
          : {}),
      };
    },
    async approvals() {
      const opened = openStore();
      if (!opened?.store) return [];
      const runs = await listDurableRuns(opened.store);
      const byRun = new Map(runs.map((item) => [item.runId, item]));
      return listDurableApprovals(opened.store).map((item) => {
        const summary = approvalSummary(item);
        return {
          ...summary,
          proposalSummary: proposalSummary(byRun.get(item.runId), item),
          associatedWorkflowId: byRun.get(item.runId)?.workflowId,
        };
      });
    },
    async approval(id) {
      const rows = await this.approvals();
      const row = rows.find((item) => item.approvalId === id);
      if (!row) return undefined;
      const opened = openStore();
      if (!opened?.store) return { ...row, subjectAvailable: false, resolutionEnabled: false, resolutionBlockReason: "Durability store is unavailable." };
      const record = opened.store.approvals.get(id);
      const checkpoint = await opened.store.getLatestCheckpoint(row.runId);
      const compiled = loadCompiled(row.associatedWorkflowId ?? "");
      const node = compiled?.nodes.find((item) => item.id === row.nodeId);
      const key = node && node.kind === "approval" && node.config && typeof node.config === "object" && "subjectStateKey" in node.config
        ? String((node.config as { subjectStateKey: string }).subjectStateKey)
        : "proposal";
      const proposal = proposalFromCheckpoint(checkpoint, key)
        ?? parseGovernedExternalActionProposal((await opened.store.listExternalActions?.(row.runId))?.find((item) => item.approvalId === id)?.proposal);
      const subjectAvailable = proposal !== undefined;
      return {
        ...row,
        subjectAvailable,
        ...(proposal ? { subject: redactRecord(proposal), diff: beforeAfter(proposal) } : {}),
        resolutionEnabled: subjectAvailable && row.status === "pending" && record !== undefined,
        ...(subjectAvailable ? {} : { resolutionBlockReason: "Exact Approval subject cannot be retrieved from durable state." }),
      };
    },
    async audit(query) {
      const opened = openStore();
      if (!opened?.store || !opened.durabilityAbsolute) return [];
      const ids = query?.runId ? [query.runId] : await opened.store.listRunIds();
      const loaded = await loadAuditEvents(opened.durabilityAbsolute, ids);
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
      return projectIntegrations(projectRoot, false).map((item) => ({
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

export function createProjectInspectionSource(projectRoot: string, storeRootOverride?: string): OperatorInspectionSource {
  const aggregation = createProjectStudioAggregation(projectRoot, storeRootOverride);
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
  allowedOrigin?: string;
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
      studio: createProjectStudioAggregation(options.projectRoot, options.storeRoot),
      operations: options.operations,
      allowedOrigin,
      protectInspection: true,
    };
  }
  const demoStudio: StudioAggregation = {
    async project() {
      const overview = await inspection.getOverview();
      return {
        readOnly: true,
        dataClass: "demonstration",
        evidenceKind: "demonstration_fixture",
        name: "AAO demonstration",
        projectId: "aao.demo",
        frameworkVersion: FRAMEWORK_PIN,
        readiness: "NOT_VERIFIED",
        durabilityRoot: null,
        registeredWorkflows: overview.workflows.map((item) => ({
          id: item.workflowId,
          version: item.version,
          source: "canonical-fixture",
          status: "NOT_VERIFIED",
          planFingerprint: item.planFingerprint,
        })),
        inspectionSources: overview.sources,
        provenance: overview.provenance,
        liveProviderVerification: "NOT_VERIFIED",
        operations: { enabled: false, reason: "Demonstration mode does not execute Workflows or resolve Approvals." },
      };
    },
    async overview() {
      const overview = await inspection.getOverview();
      const project = await this.project();
      const known = overview.counts.knownRuns;
      return {
        project,
        metrics: [
          { id: "knownRuns", label: "Known Runs", value: known, scope: "Demonstration fixture collection" },
          { id: "completedRuns", label: "Completed", value: overview.recentRuns.filter((item) => item.status === "COMPLETED").length, scope: "Bounded recent demonstration Runs" },
          { id: "failedRuns", label: "Failed", value: overview.recentRuns.filter((item) => item.status === "FAILED").length, scope: "Bounded recent demonstration Runs" },
          { id: "pendingApprovals", label: "Pending Approvals", value: overview.approvals.filter((item) => item.status === "pending").length, scope: "Demonstration Approval records" },
          { id: "unresolvedExternal", label: "Unresolved external actions", value: null, scope: "Not present on demonstration fixtures", unavailableReason: "Demonstration fixtures do not journal governed external actions" },
        ],
        recentRuns: overview.recentRuns,
        pendingApprovals: overview.approvals.filter((item) => item.status === "pending"),
        unresolvedExternalActions: [],
        ...(known === 0 ? { emptyGuidance: "This demonstration source has no Runs." } : {}),
      };
    },
    workflows: () => inspection.listWorkflows(),
    workflow: async (id: string) => (await inspection.listWorkflows()).find((item) => item.workflowId === id),
    runs: async (query) => {
      let items = await inspection.listKnownRuns({
        ...(query.status ? { status: query.status as "COMPLETED" | "FAILED" | "CANCELLED" | "WAITING" | "RUNNING" | "UNKNOWN" } : {}),
        limit: 100,
      });
      if (query.search) items = items.filter((item) => item.runId.toLowerCase().includes(query.search!.toLowerCase()));
      if (query.workflowId) items = items.filter((item) => item.workflowId === query.workflowId);
      return items;
    },
    run: async (id) => {
      try {
        const view = await inspection.getRunInspection(id);
        const advanced = await inspection.getAdvancedRunInspection(id).catch(() => undefined);
        const workflow = (await inspection.listWorkflows()).find((item) => item.workflowId === view.summary.workflowId);
        return {
          summary: view.summary,
          inspection: view,
          evidenceKind: "demonstration_fixture",
          ...(advanced ? { advanced } : {}),
          ...(workflow ? { workflow } : {}),
        };
      } catch {
        return undefined;
      }
    },
    approvals: async () =>
      (await inspection.listKnownApprovals()).map((item) => ({
        ...item,
        proposalSummary: "Demonstration proposal — subject not exposed in Studio",
      })),
    approval: async (id: string) => {
      const row = (await inspection.listKnownApprovals()).map((item) => ({
        ...item,
        proposalSummary: "Demonstration proposal — subject not exposed in Studio",
      })).find((item) => item.approvalId === id);
      if (!row) return undefined;
      return {
        ...row,
        subjectAvailable: false,
        resolutionEnabled: false,
        resolutionBlockReason: "Demonstration fixtures do not expose Approval subjects for resolution.",
      };
    },
    audit: async () => [],
    integrations: async () => projectIntegrations(undefined, false).map((item) => ({
      id: item.id,
      kind: item.kind === "crm" || item.kind === "model" || item.kind === "tool" ? item.kind : "tool",
      configured: false,
      registrationVerified: false,
      connectivityVerified: false,
      status: "not_verified",
      note: "Demonstration catalog. Not a trusted project registration.",
    })),
  };
  return {
    mode: "demo",
    evalRoot: options.evalRoot,
    dataClass: "demonstration",
    evidenceKind: "demonstration_fixture",
    inspection,
    studio: demoStudio,
    operations: options.operations,
    allowedOrigin,
    protectInspection: false,
  };
}
