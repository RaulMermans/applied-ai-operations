import { createAgentNodeExecutor } from "@aao/agent-runtime";
import { createApprovalEngine, createApprovalNodeExecutor, continueApprovedWorkflow, type ApprovalDecisionOptions, type ApprovalEditRequest } from "@aao/approval";
import { authorizationContextFromAuthority, type AuthorizationContext } from "@aao/authorization";
import { emitAuditSafely, type ApprovalFieldValue, type ApprovalProvenance, type ApprovalRecord, type AuditPort, type ExternalActionRecord, type GovernanceConfiguration, type JsonValue, type ModelPolicySpec, type NodeKind, type Principal, type ReliabilityPolicy, type RunState, type Workflow } from "@aao/contracts";
import { DurabilityError, createDurableRuntimeHost, inspectDurableRun, listDurableApprovals, listDurableRuns, type DurabilityStore, type DurableApprovalInspection, type DurableRunInspection, type DurableRunResult, type ExternalRecoveryAdmission, type ExternalRetryAdmission } from "@aao/durability";
import { createGovernanceRegistry, resolveAuthority, type GovernanceRegistry } from "@aao/governance";
import { createModelNodeExecutor, type ModelAdapterDefinition } from "@aao/model-runtime";
import { createDeterministicNodeExecutor, createNodeRegistry, createSystemClock, executeWorkflow, finalOutputExecutor, type DeterministicExecutor, type NodeExecutor, type RuntimeClock, type RuntimeExecutionState, type RuntimeTracePort, type WorkflowExecutionResult } from "@aao/runtime";
import { createToolNodeExecutor, createToolRegistry, deriveToolExecutionId, isOpenExternalPrior, reconcileExternalAction, type ExternalExecutionAdmission, type ToolAuthorizationTarget, type ToolRegistry } from "@aao/tool-runtime";
import { compileWorkflow } from "@aao/workflow-dsl";
import { defineGovernance, defineWorkflow, type ToolDefinition } from "./definitions.js";
import { asWorkflowResult, fingerprintHostBindings } from "./durable.js";
import { AAOFrameworkError } from "./errors.js";
import { deepFreeze, registrationFailure } from "./internal.js";
import { composeModels, type AgentDefinition, type ModelBindingDefinition } from "./models.js";
import { AAO_FRAMEWORK_API_VERSION } from "./version.js";
import { fingerprintCompiledPlan } from "./plan-fingerprint.js";

/**
 * The trusted host's identity boundary. AAO asks the host — and only the
 * host — which principal a Run acts for. It receives the Run id and nothing
 * else: never workflow state, node config, Tool input, model output, or MCP
 * metadata, so none of those can establish identity.
 */
export type PrincipalForRun = (context: { readonly runId: string }) => Principal;

/** The explicit time boundary (`RuntimeClock`). Defaults to the system clock; inject one for deterministic timestamps. */
export interface AAOClock {
  now(): string;
}

export interface AAOOptions {
  /** Canonical Governance configuration (see `defineGovernance`). */
  governance: GovernanceConfiguration;
  /** Required. The only source of the acting principal for Tool Authorization and Approval requests. */
  principalForRun: PrincipalForRun;
  /** Tools registered once, at construction. Duplicate `id@version` fails construction. */
  tools?: readonly ToolDefinition[];
  /**
   * Model adapters (`defineModelAdapter`: an `AdapterManifest` plus the
   * canonical `ModelAdapter` port), registered once by exact `id@version`.
   * A concrete adapter (Vercel AI SDK, for example) is imported by the host
   * from its own package, never from `@aao/framework`.
   */
  modelAdapters?: readonly ModelAdapterDefinition[];
  /** Model bindings naming an exact `adapterRef`. Each binding's capabilities must be declared supported by its adapter. */
  modelBindings?: readonly ModelBindingDefinition[];
  /** Canonical Model Policies that `model` nodes and Agents reference by id. Routing stays the Model Runtime's. */
  modelPolicies?: readonly ModelPolicySpec[];
  /** Bounded Agents for `agent` nodes, executed by the canonical Agent Runtime only. */
  agents?: readonly AgentDefinition[];
  /** Trusted host code for `deterministic` nodes, referenced by exact `executorRef`. Not an adapter. */
  deterministicExecutors?: readonly DeterministicExecutor[];
  /** Optional emit-only Trace port (e.g. an `@aao/observability` recorder). Observational only: it never changes an outcome. */
  trace?: RuntimeTracePort;
  /**
   * Optional emit-only Audit port (ADR-021), given to the Approval Engine and
   * the Tool node for their canonical events (`approval.*`, `tool.access.*`).
   * Evidence only: a failing port never changes an authorization outcome.
   */
  audit?: AuditPort;
  clock?: AAOClock;
  /**
   * Optional local durability. When set, the app uses the canonical
   * `@aao/durability` host and the store's Approval repository. In-memory
   * execution remains the default when omitted.
   */
  durability?: { store: DurabilityStore };
  /**
   * Explicit, off-by-default governed external execution. A global enable
   * flag is not enough: each Tool must be listed, registered, durable, and
   * later bound to an eligible human Approval of the exact action.
   */
  externalExecution?: { enabled: true; tools: ReadonlyArray<{ id: string; version: string }> };
}

export interface ExecuteWorkflowInput {
  /** Caller-owned Run identity. */
  runId: string;
  /** Canonical initial `RunState` (`{ runId, revision: 0, values }`). */
  initialState: RunState;
}

/**
 * A compiled, immutable Workflow bound to one application. It holds no Run
 * state: every call returns the canonical `WorkflowExecutionResult`, whose
 * `execution` (`RuntimeExecutionState`) stays the only authoritative state.
 */
export interface PreparedWorkflow {
  readonly workflow: Workflow;
  /** SHA-256 of the canonical compiled plan: identical definitions prepare identically. */
  readonly planFingerprint: string;
  /** Runs the Workflow through the canonical Runtime. Failures are returned as Runtime values, never rewrapped. */
  execute(input: ExecuteWorkflowInput): Promise<WorkflowExecutionResult>;
  /** Continues a Run waiting for Approval through the canonical Approval bridge. A still-pending Approval stays a canonical failure. */
  continue(execution: RuntimeExecutionState): Promise<WorkflowExecutionResult>;
  /** Resumes a durable Run by identity from persisted truth. Unavailable without durability. */
  resume(runId: string, options?: ResumeWorkflowOptions): Promise<WorkflowExecutionResult>;
}

/**
 * Why the trusted host resumes a Run (ADR-049). Omitted: the original resume,
 * without resume evidence.
 *
 * - `manual`: the requester continues a decided Approval. Recorded in Audit.
 * - `approval`: AAO continues it because the Approval Node sets
 *   `autoResumeOnApproval: true`. Refused otherwise. Recorded as the service
 *   `aao.auto-resume`, separate from the person who approved.
 * - `retry`: the requester retries the failed external write of a FAILED Run
 *   under the same Approval. Refused unless it is proven that the write did
 *   not take effect. If it did, the retry confirms it without writing. For a
 *   worker that holds the lease, also the write of a RUNNING Run that a crash
 *   interrupted.
 * - `recovery`: a worker that holds the Run's lease continues a RUNNING Run
 *   that another worker left behind (ADR-051).
 * - `auto_retry`: the same worker repeats a failed external write under the
 *   same proof as `retry`. The target must also offer a version check or an
 *   idempotency key. Recorded as the service `aao.auto-retry`.
 *
 * `recovery` and `auto_retry` are refused unless the store can prove a lease.
 */
export interface ResumeWorkflowOptions {
  trigger: "manual" | "approval" | "retry" | "recovery" | "auto_retry";
  /**
   * The service that continues the Run by itself, such as `worker:<id>`
   * (ADR-052). It replaces the `aao.*` names above in Trace and Audit and
   * holds no authority. A resume that a person asked for keeps that person.
   */
  executor?: Principal;
}

/** The attributable identity of a policy-driven resume. It holds no authority: the Run still acts as its requester. */
const AUTO_RESUME_PRINCIPAL: Principal = Object.freeze({ id: "aao.auto-resume", type: "service" });

const AUTO_RETRY_PRINCIPAL: Principal = Object.freeze({ id: "aao.auto-retry", type: "service" });
const RECOVERY_PRINCIPAL: Principal = Object.freeze({ id: "aao.recovery", type: "service" });

/** A small façade over the canonical Approval Engine. Records are immutable; there is no direct mutation. */
export interface AAOApprovals {
  get(approvalId: string): ApprovalRecord | undefined;
  /** `approver` is a host-attested human principal. Eligibility and self-approval rules are the Approval Engine's; its canonical `ApprovalError` (with `code`) is thrown unchanged. */
  approve(approvalId: string, approver: Principal, options?: { reason?: string; provenance?: ApprovalProvenance }): ApprovalRecord;
  reject(approvalId: string, approver: Principal, options?: { reason?: string; provenance?: ApprovalProvenance }): ApprovalRecord;
  /**
   * Approves a corrected subject (ADR-048). Only fields in the Approval
   * Node's `editPolicy` can change. `proposed` must be the exact subject that
   * was requested at `revision`. Only the edited subject can execute.
   */
  approveWithEdits(
    approvalId: string,
    approver: Principal,
    edit: { revision: number; proposed: JsonValue; changes: readonly { path: string; value: ApprovalFieldValue }[]; reason: string; provenance?: ApprovalProvenance },
  ): ApprovalRecord;
  /** Bounded local listing of persisted Approvals. Empty without durability. */
  list(): readonly DurableApprovalInspection[];
}

/**
 * Trusted host execution options for one prepared Workflow. They are never
 * read from Workflow source or state. `reliability` is the Runtime's own
 * per-node `ReliabilityPolicy` (bounded attempts, attempt timeout). The
 * canonical Runtime validates it at execution, and an invalid policy is the
 * Runtime's canonical failure, never a Framework one.
 */
export interface PrepareWorkflowOptions {
  reliability?: { policiesByNodeId: Readonly<Record<string, ReliabilityPolicy>> };
}

export interface AAORuns {
  inspect(runId: string): Promise<DurableRunInspection | undefined>;
  list(): Promise<readonly DurableRunInspection[]>;
}

export interface AAOApp {
  readonly apiVersion: typeof AAO_FRAMEWORK_API_VERSION;
  readonly durable: boolean;
  /** Compiles a canonical Workflow (no second compiler) into a `PreparedWorkflow`. Throws `AAOFrameworkError` on preparation failures only. */
  prepareWorkflow(workflow: Workflow, options?: PrepareWorkflowOptions): PreparedWorkflow;
  readonly approvals: AAOApprovals;
  readonly runs: AAORuns;
  cancel(runId: string): Promise<{ ok: true } | DurableRunResult>;
}

/**
 * Node kinds the Framework executes. Since Sprint 20 (ADR-025) `model` and
 * `agent` run through the stable adapter contract, and `deterministic`
 * runs through registered trusted host executors. `evaluator` nodes have
 * no executor and are refused at preparation instead of failing later.
 */
const SUPPORTED_NODE_KINDS: readonly NodeKind[] = ["tool", "approval", "model", "agent", "deterministic", "final_output"];

/**
 * Host-attested Authorization Context for one Tool Node execution, through
 * the canonical path only: host principal → `resolveAuthority` (Governance)
 * → `authorizationContextFromAuthority`. An unregistered principal has no
 * authority and yields `undefined`, which the Tool Runtime fails closed
 * (`TOOL_AUTHORIZATION_REQUIRED`). The allow/deny decision itself is still
 * `authorize()`, inside `executeTool`.
 */
function governedAuthorization(governance: GovernanceRegistry, tools: ToolRegistry, principalForRun: PrincipalForRun) {
  return (target: ToolAuthorizationTarget): AuthorizationContext | undefined => {
    const spec = tools.getSpec(target.toolRef);
    if (spec === undefined) return undefined;
    const principal = principalForRun(Object.freeze({ runId: target.runId }));
    const decision = resolveAuthority(governance, principal, spec.permissionClasses);
    return decision.authority === undefined ? undefined : authorizationContextFromAuthority(decision.authority);
  };
}

/**
 * Constructs one isolated AAO application: validate → register → freeze →
 * execute. Composes only existing AAO Core: a Governance registry, a Tool
 * Registry, a Model Registry and Model Policy Registry, an Agent Registry,
 * an Approval Engine, and a Node Registry with the canonical Tool, Model,
 * Agent, deterministic, Approval, and `final_output` executors. There is no
 * global registry, no environment or filesystem discovery, no plugin
 * loading, and no adapter discovery. Registration is construction-time only.
 */
export function createAAO(options: AAOOptions): AAOApp {
  if (options === null || typeof options !== "object") throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "createAAO requires an options object");
  const principalForRun = options.principalForRun;
  if (typeof principalForRun !== "function") throw new AAOFrameworkError("FRAMEWORK_PRINCIPAL_UNAVAILABLE", "createAAO requires a principalForRun function: identity comes only from the trusted host");
  const clock: RuntimeClock = options.clock ?? createSystemClock();
  if (typeof clock?.now !== "function") throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "clock must provide now()");
  if (options.tools !== undefined && !Array.isArray(options.tools)) throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "tools must be an array");
  if (options.deterministicExecutors !== undefined && !Array.isArray(options.deterministicExecutors)) throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "deterministicExecutors must be an array");
  const trace = options.trace;
  if (trace !== undefined && typeof trace?.emit !== "function") throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "trace must provide emit()");
  const audit = options.audit;
  if (audit !== undefined && typeof audit?.emit !== "function") throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "audit must provide emit()");
  if (options.durability !== undefined && (options.durability === null || typeof options.durability !== "object" || options.durability.store === null || typeof options.durability.store !== "object")) {
    throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "durability.store must be a DurabilityStore");
  }
  const durableStore = options.durability?.store;

  let governance: GovernanceRegistry;
  try {
    governance = createGovernanceRegistry(defineGovernance(options.governance));
  } catch (error) {
    if (error instanceof AAOFrameworkError) throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", error.message.slice(`${error.code}: `.length), error.diagnostics);
    throw registrationFailure("FRAMEWORK_INVALID_CONFIGURATION", "governance", error);
  }

  const tools = createToolRegistry();
  for (const tool of [...(options.tools ?? [])]) {
    try {
      // Only the canonical RegisteredTool fields; the Tool Registry re-validates, clones the spec, and captures the handler.
      const { spec, handler, retrySafety, idempotency, external } = tool;
      tools.register({ spec, handler, ...(retrySafety !== undefined ? { retrySafety } : {}), ...(idempotency !== undefined ? { idempotency } : {}), ...(external !== undefined ? { external } : {}) });
    } catch (error) {
      throw registrationFailure("FRAMEWORK_INVALID_CONFIGURATION", "tool registration", error);
    }
  }

  const externalConfig = options.externalExecution;
  const eligibleExternal = new Set<string>();
  const conditionalWriters = new Set<string>();
  if (externalConfig !== undefined) {
    if (externalConfig.enabled !== true || !Array.isArray(externalConfig.tools) || externalConfig.tools.length === 0) {
      throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "externalExecution requires enabled: true and a non-empty tools list");
    }
    if (durableStore === undefined || typeof durableStore.putExternalAction !== "function" || typeof durableStore.listExternalActions !== "function") {
      throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "externalExecution requires createAAO({ durability }) with external-action persistence");
    }
    for (const ref of externalConfig.tools) {
      if (ref === null || typeof ref !== "object" || typeof ref.id !== "string" || typeof ref.version !== "string") {
        throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "externalExecution.tools entries must be { id, version }");
      }
      const key = `${ref.id}@${ref.version}`;
      if (eligibleExternal.has(key)) throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", `externalExecution lists ${key} more than once`);
      const spec = tools.getSpec(ref);
      if (spec === undefined) throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", `externalExecution lists unregistered tool ${key}`);
      if (!spec.permissionClasses.includes("external_side_effect") || spec.permissionClasses.includes("destructive") || spec.permissionClasses.includes("sensitive_data")) {
        throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", `externalExecution tool ${key} is not an allowed external_side_effect Tool`);
      }
      const registered = (options.tools ?? []).find((tool) => tool.spec.id === ref.id && tool.spec.version === ref.version);
      if (registered?.external === undefined) {
        throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", `externalExecution tool ${key} must declare explicit provider idempotency metadata`);
      }
      eligibleExternal.add(key);
      if (registered.external.conditionalWrite === true) conditionalWriters.add(key);
    }
  }

  const { models, policies, agents } = composeModels(options);
  let deterministic: NodeExecutor;
  try {
    deterministic = createDeterministicNodeExecutor(options.deterministicExecutors ?? []);
  } catch (error) {
    throw registrationFailure("FRAMEWORK_INVALID_CONFIGURATION", "deterministic executor", error);
  }

  const hostBindingsFingerprint = fingerprintHostBindings({
    tools: [...(options.tools ?? [])].map((tool) => `${tool.spec.id}@${tool.spec.version}`).sort(),
    modelAdapters: [...(options.modelAdapters ?? [])].map((adapter) => `${adapter.manifest.id}@${adapter.manifest.version}`).sort(),
    modelBindings: [...(options.modelBindings ?? [])].map((binding) => binding.id).sort(),
    modelPolicies: [...(options.modelPolicies ?? [])].map((policy) => policy.id).sort(),
    agents: [...(options.agents ?? [])].map((agent) => `${agent.spec.id}@${agent.spec.version}`).sort(),
    deterministicExecutors: [...(options.deterministicExecutors ?? [])].map((executor) => `${executor.id}@${executor.version}`).sort(),
    externalExecution: externalConfig === undefined ? null : { enabled: true, tools: [...eligibleExternal].sort() },
  });

  const approvalEngine = createApprovalEngine({ governance, clock, ...(audit !== undefined ? { audit } : {}), ...(durableStore !== undefined ? { repository: durableStore.approvals } : {}) });
  const nodes = createNodeRegistry();
  const persistExternalAction = durableStore?.putExternalAction?.bind(durableStore);
  const listExternalActions = durableStore?.listExternalActions?.bind(durableStore);
  const resolveExternalExecution = durableStore !== undefined && eligibleExternal.size > 0 && persistExternalAction !== undefined && listExternalActions !== undefined
    ? async (target: ToolAuthorizationTarget & { stateRevision: number }): Promise<ExternalExecutionAdmission | undefined> => {
      if (!eligibleExternal.has(`${target.toolRef.id}@${target.toolRef.version}`)) return undefined;
      const spec = tools.getSpec(target.toolRef);
      const manifest = await durableStore.getRun(target.runId);
      if (spec === undefined || manifest === undefined) return undefined;
      const cancelled = (await durableStore.getCancellation(target.runId)) !== undefined;
      const approvals = (durableStore.approvals.list?.() ?? []).filter((record) => record.runId === target.runId);
      const requester = principalForRun(Object.freeze({ runId: target.runId }));
      const toolExecutionId = deriveToolExecutionId(target.runId, target.nodeId);
      const runExternalActions = await listExternalActions(target.runId);
      const previous = runExternalActions.find((item) => item.toolExecutionId === toolExecutionId);
      const unresolved = isOpenExternalPrior(previous);
      const write = async (record: ExternalActionRecord): Promise<void> => {
        await persistExternalAction(record);
      };
      const base = async (approval: ApprovalRecord, proposal: ExternalActionRecord["proposal"]): Promise<ExternalActionRecord> => {
        const previous = (await listExternalActions(target.runId)).find((item) => item.toolExecutionId === toolExecutionId);
        return {
          schemaVersion: 1,
          runId: target.runId,
          workflowId: manifest.workflowId,
          workflowVersion: manifest.workflowVersion,
          toolExecutionId,
          proposal,
          requestingPrincipal: previous?.requestingPrincipal ?? requester,
          requiredPermissionClasses: spec.permissionClasses,
          approvalId: approval.approvalId,
          approvalRequestFingerprint: approval.requestFingerprint,
          operationIdentity: toolExecutionId,
          intentStatus: previous?.intentStatus ?? "recorded",
          providerInvocationState: previous?.providerInvocationState ?? "not_called",
          ...(previous?.outcome ? { outcome: previous.outcome } : {}),
          ...(previous?.recoveryStatus ? { recoveryStatus: previous.recoveryStatus } : {}),
          ...(previous?.failureReason ? { failureReason: previous.failureReason } : {}),
        };
      };
      const admission: ExternalExecutionAdmission = {
        enabled: true,
        durable: true,
        cancelled,
        recoveryPermitsExecution: !cancelled && !unresolved,
        ...(previous ? { prior: previous } : {}),
        eligibleTool: true,
        runId: target.runId,
        workflowId: manifest.workflowId,
        workflowVersion: manifest.workflowVersion,
        stateRevision: target.stateRevision,
        requestingPrincipal: requester,
        approvals,
        runExternalActions,
        persistIntent: async (proposal, approval) => {
          const current = await base(approval, proposal);
          if (current.outcome?.status === "confirmed") return;
          if (isOpenExternalPrior(current)) {
            throw new Error("unresolved");
          }
          // A new attempt starts clean: a stale "rejected" outcome would hide a crash during this one.
          await write({ ...withoutOutcome(current), intentStatus: "recorded", providerInvocationState: "not_called" });
        },
        persistInvocation: async (proposal, approval) => {
          const current = await base(approval, proposal);
          if (current.outcome?.status === "confirmed") return;
          if (isOpenExternalPrior(current) && current.providerInvocationState === "called") {
            throw new Error("unresolved");
          }
          await write({ ...withoutOutcome(current), intentStatus: "invoked", providerInvocationState: "called" });
        },
        persistOutcome: async (input) => {
          const current = await base(input.approval, input.proposal);
          if (input.outcome === "confirmed" && (input.evidence === undefined || input.evidence.verified !== true)) {
            throw new Error("missing_verification_evidence");
          }
          const confirmed = input.outcome === "confirmed"
            ? { status: "confirmed" as const, verifiedAt: clock.now(), evidence: input.evidence as Record<string, JsonValue> }
            : input.outcome === "unknown"
              ? { status: "unknown" as const, reasonCode: "external_outcome_unknown" }
              : input.outcome === "provider_rejected"
                ? { status: "provider_rejected" as const, reasonCode: input.failureReason ?? "provider_rejected", ...(input.retryAfterMs === undefined ? {} : { retryAfterMs: input.retryAfterMs }) }
                : undefined;
          await write({
            ...current,
            intentStatus: input.outcome === "confirmed" ? "completed" : input.outcome === "unknown" ? "unknown" : "blocked",
            providerInvocationState: input.invocationState,
            ...(confirmed ? { outcome: confirmed } : {}),
            ...(input.recoveryStatus ? { recoveryStatus: input.recoveryStatus } : {}),
            ...(input.failureReason ? { failureReason: input.failureReason } : {}),
          });
        },
      };
      return admission;
    }
    : undefined;
  /**
   * Decides whether a failed external write may be retried (ADR-049). It
   * reads the journal and, only for an unknown outcome, the target system.
   * It never writes to the target.
   */
  const admitExternalRetry = async ({ runId, nodeId, automatic }: { runId: string; nodeId: string; automatic: boolean }): Promise<ExternalRetryAdmission> => {
    const refuse = (code: Extract<ExternalRetryAdmission, { ok: false }>["code"]): ExternalRetryAdmission => ({ ok: false, code });
    const toolExecutionId = deriveToolExecutionId(runId, nodeId);
    const record = (await listExternalActions?.(runId))?.find((item) => item.toolExecutionId === toolExecutionId);
    if (!record || !persistExternalAction || !eligibleExternal.has(`${record.proposal.toolRef.id}@${record.proposal.toolRef.version}`)) return refuse("DURABILITY_RETRY_NOT_ALLOWED");
    const approval = approvalEngine.getApproval(record.approvalId);
    if (!approval || approval.runId !== runId || approval.status !== "approved" || approvalEngine.revalidateApproved(approval) !== undefined) return refuse("DURABILITY_RETRY_APPROVAL_INVALID");
    const admit = (basis: Extract<ExternalRetryAdmission, { ok: true }>["basis"]): ExternalRetryAdmission => ({ ok: true, approvalId: approval.approvalId, basis });
    if (record.outcome?.status === "confirmed") return admit("verified_applied");
    // Without a person, a write is only repeated where the target itself refuses a second copy.
    // The Tool declares that protection. A proposal cannot claim it (ADR-054).
    const conditional = conditionalWriters.has(`${record.proposal.toolRef.id}@${record.proposal.toolRef.version}`) && Object.keys(record.proposal.providerPreconditions ?? {}).length > 0;
    const unprotected = automatic && record.proposal.providerIdempotency !== "supported" && !conditional;
    if (record.outcome?.status === "provider_rejected") return record.outcome.reasonCode === "PRECONDITION_FAILED" ? refuse("DURABILITY_RETRY_TARGET_CHANGED") : unprotected && record.outcome.reasonCode === "VERIFIED_NOT_APPLIED" ? refuse("DURABILITY_RETRY_UNPROTECTED") : admit(record.outcome.reasonCode === "VERIFIED_NOT_APPLIED" ? "verified_not_applied" : "provider_rejected");
    if (!isOpenExternalPrior(record)) return admit("not_invoked");
    const found = await reconcileExternalAction({ tools, record });
    if (found.status === "indeterminate") return refuse("DURABILITY_RETRY_OUTCOME_UNKNOWN");
    const settled = { ...withoutOutcome(record), providerInvocationState: "reconciled" as const, recoveryStatus: "reconciled" as const };
    if (found.status === "applied") {
      await persistExternalAction({ ...settled, intentStatus: "completed", outcome: { status: "confirmed", verifiedAt: clock.now(), evidence: found.evidence } });
      return admit("verified_applied");
    }
    await persistExternalAction({ ...settled, intentStatus: "blocked", outcome: { status: "provider_rejected", reasonCode: "VERIFIED_NOT_APPLIED" } });
    return unprotected ? refuse("DURABILITY_RETRY_UNPROTECTED") : admit("verified_not_applied");
  };
  /**
   * Decides whether an external write that a crash interrupted may run again
   * (ADR-051). The journal is written before the provider is called, so a
   * missing record proves that nothing was sent.
   */
  const admitExternalRecovery = async ({ runId, nodeId, toolRef }: { runId: string; nodeId: string; toolRef: unknown }): Promise<ExternalRecoveryAdmission | undefined> => {
    const ref = toolRef as { id?: unknown; version?: unknown } | undefined;
    if (!eligibleExternal.has(`${String(ref?.id)}@${String(ref?.version)}`)) return undefined;
    const toolExecutionId = deriveToolExecutionId(runId, nodeId);
    const record = (await listExternalActions?.(runId))?.find((item) => item.toolExecutionId === toolExecutionId);
    if (!record) return { ok: true };
    const admission = await admitExternalRetry({ runId, nodeId, automatic: true });
    return admission.ok ? { ok: true } : { ok: false, code: admission.code };
  };

  nodes.register(createToolNodeExecutor({
    tools,
    resolveAuthorizationContext: governedAuthorization(governance, tools, principalForRun),
    ...(audit !== undefined ? { audit } : {}),
    ...(eligibleExternal.size > 0 ? { eligibleExternalTool: (ref) => eligibleExternal.has(`${ref.id}@${ref.version}`) } : {}),
    ...(resolveExternalExecution ? { resolveExternalExecution } : {}),
  }));
  nodes.register(createApprovalNodeExecutor(approvalEngine, (runId) => principalForRun(Object.freeze({ runId }))));
  nodes.register(createModelNodeExecutor({ models, policies }));
  nodes.register(createAgentNodeExecutor({ agents, models, policies }));
  nodes.register(deterministic);
  nodes.register(finalOutputExecutor);
  const runtimeOptions = Object.freeze({ clock, ...(trace !== undefined ? { trace } : {}) });

  function prepareWorkflow(input: Workflow, prepareOptions?: PrepareWorkflowOptions): PreparedWorkflow {
    const workflow = defineWorkflow(input);
    const compiled = compileWorkflow(workflow);
    if (!compiled.ok) throw new AAOFrameworkError("FRAMEWORK_WORKFLOW_COMPILE_FAILED", `workflow ${workflow.id}@${workflow.version} does not compile`, compiled.diagnostics);
    const unsupported = workflow.nodes.filter((node) => !SUPPORTED_NODE_KINDS.includes(node.kind));
    if (unsupported.length > 0) {
      throw new AAOFrameworkError(
        "FRAMEWORK_FEATURE_NOT_AVAILABLE",
        `Framework V1 executes ${SUPPORTED_NODE_KINDS.join(", ")} nodes only`,
        unsupported.map((node) => ({ code: "NODE_KIND_NOT_AVAILABLE", message: `node kind "${node.kind}" is not executable through @aao/framework yet`, nodeId: node.id })),
      );
    }
    // The plan stays private to this closure: no caller reference can reach what the Runtime executes.
    const plan = compiled.plan;
    // Snapshotted now (JSON copy), so later caller mutation cannot change a prepared Workflow's policy.
    const policies = prepareOptions?.reliability?.policiesByNodeId;
    const options = policies === undefined ? runtimeOptions : Object.freeze({ ...runtimeOptions, reliability: { policiesByNodeId: JSON.parse(JSON.stringify(policies)) as Record<string, ReliabilityPolicy> } });
    const planFingerprint = fingerprintCompiledPlan(plan);
    if (durableStore !== undefined) {
      const host = createDurableRuntimeHost({
        store: durableStore,
        plan,
        registry: nodes,
        approvals: approvalEngine,
        clock,
        ...(trace !== undefined ? { trace } : {}),
        ...(audit !== undefined ? { audit } : {}),
        ...(policies === undefined ? {} : { reliability: { policiesByNodeId: JSON.parse(JSON.stringify(policies)) as Record<string, ReliabilityPolicy> } }),
        runBindings: {
          requesterForRun: (runId) => principalForRun(Object.freeze({ runId })),
          hostBindingsFingerprint,
        },
        ...(resolveExternalExecution ? { admitExternalRetry, admitExternalRecovery: (target) => admitExternalRecovery({ ...target, toolRef: plan.nodesById[target.nodeId]?.config.toolRef }) } : {}),
      });
      return Object.freeze({
        workflow,
        planFingerprint: host.planFingerprint,
        execute: async (request: ExecuteWorkflowInput) => asWorkflowResult(await host.execute({ runId: request?.runId, initialState: request?.initialState })),
        continue: async (execution: RuntimeExecutionState) => asWorkflowResult(await host.resume(execution?.run?.runId)),
        resume: async (runId: string, resumeOptions?: ResumeWorkflowOptions) => {
          if (resumeOptions === undefined) return asWorkflowResult(await host.resume(runId));
          const { trigger, executor } = resumeOptions;
          if (executor !== undefined && executor.type !== "service") throw new AAOFrameworkError("FRAMEWORK_INVALID_CONFIGURATION", "resume executor must be a service principal");
          if (trigger === "auto_retry") return asWorkflowResult(await host.resume(runId, { trigger: "retry", automatic: true, resumedBy: executor ?? AUTO_RETRY_PRINCIPAL }));
          return asWorkflowResult(await host.resume(runId, { trigger, resumedBy: trigger === "approval" ? executor ?? AUTO_RESUME_PRINCIPAL : trigger === "recovery" ? executor ?? RECOVERY_PRINCIPAL : principalForRun(Object.freeze({ runId })) }));
        },
      });
    }
    return Object.freeze({
      workflow,
      planFingerprint,
      execute: (request: ExecuteWorkflowInput) => executeWorkflow({ runId: request?.runId, initialState: request?.initialState, plan, registry: nodes, options }),
      continue: (execution: RuntimeExecutionState) => continueApprovedWorkflow(approvalEngine, { plan, registry: nodes, execution, options }),
      resume: async () => {
        throw new AAOFrameworkError("FRAMEWORK_FEATURE_NOT_AVAILABLE", "resume requires createAAO({ durability })");
      },
    });
  }

  const approvals: AAOApprovals = Object.freeze({
    get: (approvalId: string) => approvalEngine.getApproval(approvalId),
    approve: (approvalId: string, approver: Principal, options?: ApprovalDecisionOptions) => approvalEngine.approve(approvalId, approver, options),
    reject: (approvalId: string, approver: Principal, options?: ApprovalDecisionOptions) => approvalEngine.reject(approvalId, approver, options),
    approveWithEdits: (approvalId: string, approver: Principal, edit: ApprovalEditRequest) => approvalEngine.approveWithEdits(approvalId, approver, edit),
    list: () => (durableStore !== undefined ? listDurableApprovals(durableStore) : []),
  });

  const runs: AAORuns = Object.freeze({
    inspect: (runId: string) => durableStore === undefined ? Promise.resolve(undefined) : inspectDurableRun(durableStore, runId),
    list: () => durableStore === undefined ? Promise.resolve([]) : listDurableRuns(durableStore),
  });

  async function cancel(runId: string): Promise<{ ok: true } | DurableRunResult> {
    if (durableStore === undefined) throw new AAOFrameworkError("FRAMEWORK_FEATURE_NOT_AVAILABLE", "cancellation requires createAAO({ durability })");
    const requestedBy = principalForRun(Object.freeze({ runId }));
    try {
      const cancellation = await durableStore.requestCancellation(runId, clock.now(), { requestedBy });
      emitAuditSafely(audit, { type: "run.cancellation.requested", runId, actor: { id: requestedBy.id, type: requestedBy.type }, target: { kind: "run", runId }, occurredAt: cancellation.requestedAt, key: { runId }, payload: {} });
      return { ok: true };
    } catch (error) {
      const code = error instanceof DurabilityError ? error.code : "DURABILITY_IO_FAILED";
      return { ok: false, failure: { code, message: code } };
    }
  }

  return deepFreeze({ apiVersion: AAO_FRAMEWORK_API_VERSION, durable: durableStore !== undefined, prepareWorkflow, approvals, runs, cancel });
}

/** The journal record without the result of an earlier attempt. */
function withoutOutcome(record: ExternalActionRecord): ExternalActionRecord {
  const { outcome: _outcome, failureReason: _failureReason, recoveryStatus: _recoveryStatus, ...rest } = record;
  return rest;
}
