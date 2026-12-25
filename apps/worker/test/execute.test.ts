import { describe, expect, it } from "vitest";
import type { DurableCheckpoint, DurableJob, DurableJobPayload } from "@aao/durability";
import { deriveToolExecutionId } from "@aao/tool-runtime";
import { MAX_CLAIMS, MAX_PROVIDER_WAIT_MS, executeJob, type ExecutionContext } from "../src/execute.js";

const RUN = "run.a";
const RESUME: DurableJobPayload = { kind: "resume", trigger: "approval", approvalId: "approval.1" };
const START: DurableJobPayload = { kind: "start", values: { accountId: "acc001" } };
const job = (payload: DurableJobPayload, over: Partial<DurableJob> = {}): DurableJob => ({ jobId: "job.1", runId: RUN, workflowId: "flow", workflowVersion: "1.0.0", payload, state: "leased", attempt: 1, retryCount: 0, leaseEpoch: 1, workerId: "worker.a", availableAt: "T", createdAt: "T", updatedAt: "T", ...over });
type Failure = { code: string; category?: string; nodeId?: string };
const at = (status: string, sequence = 3, failure?: Failure) => ({ sequence, executionSnapshot: { run: { status } }, ...(failure ? { failure } : {}) }) as unknown as DurableCheckpoint;
const writeFailed = (code: string, category: string, sequence = 3) => at("FAILED", sequence, { code, category, nodeId: "apply" });
const journal = (outcome?: { status: string; reasonCode?: string }) => [{ toolExecutionId: deriveToolExecutionId(RUN, "apply"), ...(outcome ? { outcome } : {}) }];

/** `states` are what the store shows before and after the one step that the worker takes. */
async function run(item: DurableJob, states: (DurableCheckpoint | undefined)[], options: { actions?: unknown[]; result?: unknown; known?: boolean; maxRetries?: number } = {}) {
  const steps: string[] = [];
  let read = 0;
  const step = (name: string) => { steps.push(name); return Promise.resolve(options.result ?? { ok: true }); };
  const context = {
    app: { prepareWorkflow: () => ({ execute: () => step("execute"), resume: (_run: string, { trigger }: { trigger: string }) => step(trigger) }) },
    backend: { store: { getLatestCheckpoint: async () => states[Math.min(read++, states.length - 1)], listExternalActions: async () => options.actions ?? [] } },
    workflow: () => (options.known === false ? undefined : {}),
    executor: { id: "worker:worker.a", type: "service" }, maxRetries: options.maxRetries ?? 5, retryBaseMs: 100, retryMaxMs: 1_000, spread: () => 0,
  } as unknown as ExecutionContext;
  return { settlement: await executeJob(item, context), steps };
}
const refused = (code: string) => ({ ok: false, failure: { code: "RUNTIME_FAILED", details: { durabilityCode: code } } });

describe("which step a job takes", () => {
  it.each([
    ["a new start", START, 0, undefined, ["execute"]],
    ["a start whose worker died on the way", START, 0, at("RUNNING"), ["recovery"]],
    ["a start that already waits for approval", START, 0, at("WAITING_FOR_APPROVAL"), []],
    ["an approved resume", RESUME, 0, at("WAITING_FOR_APPROVAL"), ["approval"]],
    ["a resume whose worker died on the way", RESUME, 0, at("RUNNING"), ["recovery"]],
    ["any job of a finished Run", RESUME, 0, at("COMPLETED"), []],
    ["a cancelled Run, so that the cancellation is reported", RESUME, 0, at("CANCELLED"), ["recovery"]],
    ["a person's retry of the failure they saw", { kind: "retry", fromSequence: 3 } as const, 0, writeFailed("X", "PERMANENT_DEPENDENCY"), ["retry"]],
    ["a person's retry that was already used", { kind: "retry", fromSequence: 2 } as const, 0, writeFailed("X", "PERMANENT_DEPENDENCY"), []],
    ["a scheduled retry", RESUME, 1, writeFailed("X", "RATE_LIMIT"), ["auto_retry"]],
    ["a failure that no worker classified yet", RESUME, 0, writeFailed("X", "RATE_LIMIT"), []],
  ])("%s", async (_name, payload, retryCount, before, steps) => {
    expect((await run(job(payload, { retryCount, attempt: retryCount + 1 }), [before, before ?? at("COMPLETED")])).steps).toEqual(steps);
  });
});

describe("how a job ends", () => {
  const settle = async (after: DurableCheckpoint, actions: unknown[] = [], over: Partial<DurableJob> = {}) => (await run(job(RESUME, over), [at("WAITING_FOR_APPROVAL"), after], { actions })).settlement;

  it("is done once the Run finished, waits, or failed away from an external write", async () => {
    for (const after of [at("COMPLETED"), at("CANCELLED"), at("WAITING_FOR_APPROVAL"), at("FAILED", 4, { code: "VALIDATION_FAILED", nodeId: "validate" })]) expect(await settle(after)).toEqual({ state: "done" });
  });

  it("schedules a transient failure with growing delays, and parks it at the limit", async () => {
    const actions = journal({ status: "provider_rejected", reasonCode: "RATE_LIMITED" });
    const failed = writeFailed("RATE_LIMITED", "RATE_LIMIT", 4);
    expect(await settle(failed, actions)).toEqual({ state: "retry", code: "RATE_LIMITED", delayMs: 100 });
    // The job is on its third try, so the Run is FAILED before the step too.
    expect((await run(job(RESUME, { retryCount: 2, attempt: 3 }), [failed, failed], { actions })).settlement).toEqual({ state: "retry", code: "RATE_LIMITED", delayMs: 400 });
    expect((await run(job(RESUME, { retryCount: 5, attempt: 6 }), [failed, failed], { actions })).settlement).toEqual({ state: "parked", code: "RATE_LIMITED" });
  });

  it("waits as long as the provider asked, and parks the job if that is too long", async () => {
    const after = async (retryAfterMs: number) => settle(writeFailed("RATE_LIMITED", "RATE_LIMIT", 4), journal({ status: "provider_rejected", reasonCode: "RATE_LIMITED", retryAfterMs } as never));
    expect(await after(0)).toEqual({ state: "retry", code: "RATE_LIMITED", delayMs: 100 });
    expect(await after(42_000)).toEqual({ state: "retry", code: "RATE_LIMITED", delayMs: 42_000 });
    expect(await after(MAX_PROVIDER_WAIT_MS)).toEqual({ state: "retry", code: "RATE_LIMITED", delayMs: MAX_PROVIDER_WAIT_MS });
    expect(await after(MAX_PROVIDER_WAIT_MS + 1)).toEqual({ state: "parked", code: "RATE_LIMITED" });
  });

  it("looks again after an unclear outcome, and never treats it as final", async () => {
    for (const outcome of [undefined, { status: "unknown" }, { status: "effect_unconfirmed" }]) expect(await settle(writeFailed("OUTCOME_UNKNOWN", "PERMANENT_DEPENDENCY", 4), journal(outcome))).toMatchObject({ state: "retry" });
  });

  it("parks a final refusal at once", async () => {
    expect(await settle(writeFailed("PROVIDER_REJECTED", "PERMANENT_DEPENDENCY", 4), journal({ status: "provider_rejected", reasonCode: "PROVIDER_REJECTED" }))).toEqual({ state: "parked", code: "PROVIDER_REJECTED" });
  });

  it("parks what AAO refused to prove, and tries again when only the proof was missing", async () => {
    const outcome = async (code: string) => (await run(job(RESUME), [at("RUNNING"), at("RUNNING")], { result: refused(code) })).settlement;
    expect(await outcome("DURABILITY_RETRY_UNPROTECTED")).toEqual({ state: "parked", code: "DURABILITY_RETRY_UNPROTECTED" });
    expect(await outcome("DURABILITY_RETRY_TARGET_CHANGED")).toMatchObject({ state: "parked" });
    expect(await outcome("DURABILITY_RETRY_OUTCOME_UNKNOWN")).toMatchObject({ state: "retry" });
    expect(await outcome("DURABILITY_IO_FAILED")).toMatchObject({ state: "retry" });
  });

  it("settles nothing after the lease was lost", async () => {
    await expect(run(job(RESUME), [at("RUNNING")], { result: refused("DURABILITY_LEASE_LOST") })).rejects.toMatchObject({ code: "DURABILITY_LEASE_LOST" });
  });

  it("parks a job that keeps killing its workers, and one that no registered workflow matches", async () => {
    expect(await run(job(START, { attempt: MAX_CLAIMS + 1 }), [undefined])).toEqual({ settlement: { state: "parked", code: "WORKER_ATTEMPTS_EXHAUSTED" }, steps: [] });
    expect((await run(job(START, { attempt: MAX_CLAIMS + 3, retryCount: 3 }), [undefined, at("COMPLETED")])).settlement).toEqual({ state: "done" });
    expect((await run(job(START), [undefined], { known: false })).settlement).toEqual({ state: "parked", code: "WORKFLOW_NOT_REGISTERED" });
    expect((await run(job(RESUME), [undefined])).settlement).toEqual({ state: "parked", code: "DURABLE_RUN_NOT_FOUND" });
  });
});
