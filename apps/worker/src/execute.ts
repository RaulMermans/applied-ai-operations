import type { Workflow } from "@aao/contracts";
import { isRetryableFailureCategory, type Principal } from "@aao/contracts";
import { DurabilityError, retryDelayMs, type DurableBackend, type DurableCheckpoint, type DurableJob, type JobSettlement } from "@aao/durability";
import type { TrustedHost } from "@aao/framework/project";
import { deriveToolExecutionId } from "@aao/tool-runtime";

/** Stops a Run that keeps killing its workers. Planned retries do not count. */
export const MAX_CLAIMS = 10;
/** The longest pause a provider can ask for. A longer one parks the job, so that a person sees it. */
export const MAX_PROVIDER_WAIT_MS = 15 * 60_000;

export interface ExecutionContext {
  readonly app: TrustedHost["app"];
  readonly backend: DurableBackend;
  readonly workflow: (id: string, version: string) => Workflow | undefined;
  /** This worker. Trace and Audit name it as the one that continued the Run, next to the requester and the approver. */
  readonly executor: Principal;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly retryMaxMs: number;
  /** 0 to 1. Spreads retries of several workers. */
  readonly spread?: () => number;
}

type RunResult = Awaited<ReturnType<ReturnType<TrustedHost["app"]["prepareWorkflow"]>["resume"]>>;

/** Worth another try later: the target system could not be read, or the database failed for a moment. Nothing was decided. */
const TRY_LATER = new Set(["DURABILITY_RETRY_OUTCOME_UNKNOWN", "DURABILITY_IO_FAILED", "DURABILITY_CONFLICT", "DURABLE_RUN_BUSY"]);

/**
 * Runs one leased job and says how to settle it. A job only names an
 * intent. What happens comes from the stored Run, so a job that is claimed
 * again after a crash continues where the Run stands and repeats nothing.
 */
export async function executeJob(job: DurableJob, context: ExecutionContext): Promise<JobSettlement> {
  const { app, backend } = context;
  if (job.attempt - job.retryCount > MAX_CLAIMS) return { state: "parked", code: "WORKER_ATTEMPTS_EXHAUSTED" };
  const workflow = context.workflow(job.workflowId, job.workflowVersion);
  if (!workflow) return { state: "parked", code: "WORKFLOW_NOT_REGISTERED" };
  const prepared = app.prepareWorkflow(workflow);
  const before = await backend.store.getLatestCheckpoint(job.runId);

  let result: RunResult | undefined;
  if (before) {
    result = await advance(job, before, (trigger) => prepared.resume(job.runId, { trigger, executor: context.executor }));
  } else if (job.payload.kind === "start") {
    result = await prepared.execute({ runId: job.runId, initialState: { runId: job.runId, revision: 0, values: { request: job.payload.values } } });
  } else {
    return { state: "parked", code: "DURABLE_RUN_NOT_FOUND" };
  }

  const refusal = durabilityCode(result);
  if (refusal === "DURABILITY_LEASE_LOST") throw new DurabilityError("DURABILITY_LEASE_LOST");
  if (refusal) return TRY_LATER.has(refusal) ? later(job, context, refusal) : { state: "parked", code: refusal };
  return settlementFor(job, context, await backend.store.getLatestCheckpoint(job.runId));
}

/** The one step that the stored Run allows now. `undefined` means that there is nothing left to run. */
async function advance(job: DurableJob, checkpoint: DurableCheckpoint, resume: (trigger: "manual" | "approval" | "retry" | "recovery" | "auto_retry") => Promise<RunResult>): Promise<RunResult | undefined> {
  const { payload } = job;
  switch (checkpoint.executionSnapshot.run.status) {
    case "COMPLETED":
      return undefined;
    case "CANCELLED":
      return resume("recovery");
    case "WAITING_FOR_APPROVAL":
      return payload.kind === "resume" ? resume(payload.trigger) : undefined;
    case "FAILED":
      if (payload.kind === "retry" && payload.fromSequence === checkpoint.sequence) return resume("retry");
      // Only a retry that a worker scheduled itself may write again. A crash before that point is classified below.
      return job.retryCount > 0 ? resume("auto_retry") : undefined;
    default:
      // A person asked for this write after a crash left it unproven. Their request counts for one attempt: if this
      // worker stops too, the next one must not take it as a new request.
      if (payload.kind === "retry" && payload.fromSequence === checkpoint.sequence && job.attempt === 1) return resume("retry");
      return resume("recovery");
  }
}

/** Decides from stored facts only, so any worker reaches the same answer. */
async function settlementFor(job: DurableJob, context: ExecutionContext, checkpoint: DurableCheckpoint | undefined): Promise<JobSettlement> {
  const status = checkpoint?.executionSnapshot.run.status;
  if (status === "COMPLETED" || status === "CANCELLED" || status === "WAITING_FOR_APPROVAL") return { state: "done" };
  if (status !== "FAILED") return later(job, context, "RUN_INCOMPLETE");
  const failure = checkpoint!.failure;
  const executionId = failure?.nodeId ? deriveToolExecutionId(job.runId, failure.nodeId) : undefined;
  const action = (await context.backend.store.listExternalActions?.(job.runId))?.find((item) => item.toolExecutionId === executionId);
  // The Run failed before or away from an external write. It is final, and Studio shows why.
  if (!action) return { state: "done" };
  const unproven = action.outcome === undefined || action.outcome.status === "unknown" || action.outcome.status === "effect_unconfirmed";
  const code = unproven ? "EXTERNAL_OUTCOME_UNKNOWN" : (action.outcome && "reasonCode" in action.outcome ? action.outcome.reasonCode : undefined) ?? failure?.executorFailure?.code ?? "EXTERNAL_WRITE_FAILED";
  const transient = failure?.category !== undefined && isRetryableFailureCategory(failure.category);
  const waitMs = action.outcome?.status === "provider_rejected" ? action.outcome.retryAfterMs ?? 0 : 0;
  return unproven || transient ? later(job, context, code, waitMs) : { state: "parked", code };
}

/** Waits at least as long as the provider asked, and longer if our own backoff is longer. */
function later(job: DurableJob, context: ExecutionContext, code: string, waitMs = 0): JobSettlement {
  if (job.retryCount >= context.maxRetries || waitMs > MAX_PROVIDER_WAIT_MS) return { state: "parked", code };
  return { state: "retry", code, delayMs: Math.max(waitMs, retryDelayMs(job.retryCount, { baseMs: context.retryBaseMs, maxMs: context.retryMaxMs, spread: (context.spread ?? Math.random)() })) };
}

function durabilityCode(result: RunResult | undefined): string | undefined {
  if (!result || result.ok) return undefined;
  const detail = result.failure.details?.durabilityCode;
  if (typeof detail === "string") return detail;
  if (result.failure.code === "DURABILITY_PERSISTENCE_FAILED") return "DURABILITY_IO_FAILED";
  return /^(DURABILITY|DURABLE)_/.test(result.failure.code) ? result.failure.code : undefined;
}
