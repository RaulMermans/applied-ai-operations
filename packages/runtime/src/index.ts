// @aao/runtime — the first production execution engine for a
// `CompiledWorkflowPlan`, now a *managed* run execution system (Sprint 5;
// see docs/architecture/runtime-v1.md, docs/architecture/runtime-state-management.md,
// and ADR-009/ADR-010). Provides a Node Registry, runtime preflight,
// deterministic execution over unconditional routing, an authoritative Run
// lifecycle, an authoritative Node lifecycle, revisioned state with
// explicit state-patch application, an explicit clock boundary, safe
// execution snapshots, and a small structured failure taxonomy. Consumes
// @aao/contracts and @aao/workflow-dsl as canonical sources of truth; never
// parses workflow source, never redefines Run/Node kinds or statuses, and
// performs no built-in model/tool/agent execution or persistence. Approval waits use trusted registered executors.
// Durable execution (ADR-019) is a host capability: the Runtime exposes a
// generic durability port and `resumeWorkflow`; storage lives in @aao/durability.

export type {
  NodeExecutor,
  NodeExecutionContext,
  NodeExecutionResult,
  NodeExecutorFailure,
  NodePreflightContext,
  NodePreflightResult,
  NodeRegistry,
  RuntimeOptions,
  RuntimeReliabilityOptions,
  RuntimeSleeper,
  NodeAttemptFailure,
  ExecuteWorkflowRequest,
  ContinueWaitingWorkflowRequest,
  ResumeWorkflowRequest,
  NodeRecoveryDirective,
  RuntimeDurabilityHooks,
  RuntimeTracePort,
  NodeTraceContext,
  NodeTraceEventDraft,
  NodeAttemptIntent,
  NodeAttemptOutcome,
  RuntimeWaitState,
  NodeExecutionRecord,
  RuntimeExecutionState,
  RuntimeFailureCode,
  RuntimeFailure,
  WorkflowExecutionResult,
} from "./types.js";

export { createNodeRegistry } from "./registry.js";
export { createRuntimeV1Registry, finalOutputExecutor } from "./default-registry.js";
export {
  createDeterministicNodeExecutor,
  DeterministicExecutorRefSchema,
  DeterministicNodeConfigSchema,
  DETERMINISTIC_NODE_FAILURE_NAMESPACE,
  type DeterministicExecutor,
  type DeterministicExecutorContext,
  type DeterministicExecutorRef,
  type DeterministicExecutorResult,
  type DeterministicNodeConfig,
} from "./deterministic.js";
export { applyStatePatch, cloneRunState, captureStateSnapshot } from "./state.js";
export { runPreflight } from "./preflight.js";
export { validateRuntimeInput } from "./runtime-input-validation.js";
export { validateNodeExecutionResult } from "./node-result-validation.js";
export { cloneJsonValue, isJsonSafe, JSON_SAFETY_LIMITS } from "./json-safety.js";
export { RUNTIME_FAILURE_CODES } from "./types.js";
export { executeWorkflow, continueWaitingWorkflow, resumeWorkflow, reopenFailedNode, reopenCount } from "./engine.js";
export { NodeExecutionRecordSchema, NodeAttemptOutcomeSchema, RuntimeFailureSchema, parseNodeAttemptOutcome, parseExecutionHistory, parseRuntimeFailure, validateExecutionAgainstPlan } from "./execution-records.js";

export { DEFAULT_RELIABILITY_POLICY, createSystemSleeper } from "./reliability.js";

export type { RuntimeClock } from "./clock.js";
export { createSystemClock } from "./clock.js";

export { isLegalRunTransition, transitionRunRecord, createRunRecord, setCurrentNodeId, IllegalRunTransitionError } from "./run-lifecycle.js";

export type { NodeStatusMap } from "./node-lifecycle.js";
export { isLegalNodeTransition, transitionNodeStatus, initializeNodeStatuses, IllegalNodeTransitionError } from "./node-lifecycle.js";

export { RuntimeExecutionSnapshotSchema, type RuntimeExecutionSnapshot, captureExecutionSnapshot, validateSnapshotAgainstPlan } from "./execution-snapshot.js";
