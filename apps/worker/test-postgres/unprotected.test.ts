import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, inject, it } from "vitest";
import { inspectDurableRun, runCondition, type DurableBackend, type JobSettlement } from "@aao/durability";
import { createPool, createPostgresBackend } from "@aao/durability-postgres";
import { createAAO, defineTool, defineWorkflow, type JsonObject, type ToolHandlerResult, type ToolReconcileResult } from "@aao/framework";
import { executeJob } from "../src/execute.js";
import { alice, bob, governanceInput } from "../../../packages/framework/test/support.js";

/**
 * What a worker does by itself after a lost answer depends on the target. If
 * the target cannot refuse a second copy, only a person may repeat the write.
 */
const RUN = "run.x";
const TOOL = { id: "crm.update", version: "1.0.0" };
let backend: DurableBackend;
let pool: ReturnType<typeof createPool>;
afterEach(async () => { await backend.close(); await pool.end(); });

/** `claimed`: the proposal carries preconditions. `conditional`: the Tool also declares that its target enforces them. */
async function world(target: boolean | "claimed" | "conditional", reconcile: () => Promise<ToolReconcileResult>, answers: (ToolHandlerResult | "crash")[]) {
  const projectId = `project.${randomBytes(6).toString("hex")}`;
  const connectionString = inject("databaseUrl");
  backend = createPostgresBackend({ connectionString, projectId, poolSize: 4 });
  pool = createPool({ connectionString, poolSize: 1 });
  const written: JsonObject[] = [];
  const providerIdempotency = target === true ? "supported" as const : "none" as const;
  const app = createAAO({
    governance: governanceInput(), principalForRun: () => alice, trace: backend.trace, audit: backend.audit, durability: { store: backend.store },
    tools: [defineTool({
      spec: { schemaVersion: 1, ...TOOL, name: "Update", inputSchema: { type: "object", additionalProperties: true }, outputSchema: { type: "object", additionalProperties: true }, permissionClasses: ["external_side_effect"] },
      idempotency: "execution_id", external: { operation: "crm.update", targetSystem: "crm", providerIdempotency, ...(target === "conditional" ? { conditionalWrite: true } : {}) },
      handler: {
        async execute({ input }) {
          written.push(input as JsonObject);
          const answer = answers.shift() ?? { ok: true, output: { verified: true } };
          return answer === "crash" ? new Promise<never>(() => undefined) : answer;
        },
        reconcile,
      },
    })],
    externalExecution: { enabled: true, tools: [TOOL] },
  });
  const workflow = defineWorkflow({
    schemaVersion: 1, id: "flow", version: "1.0.0", name: "Flow", entryNodeId: "approve",
    nodes: [
      { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"], autoResumeOnApproval: true } },
      { id: "update", kind: "tool", config: { toolRef: TOOL, inputStateKey: "proposal", resultStateKey: "result" } },
      { id: "done", kind: "final_output", config: {} },
    ],
    edges: [{ sourceNodeId: "approve", targetNodeId: "update" }, { sourceNodeId: "update", targetNodeId: "done" }],
  });
  const enqueue = (payload: Parameters<Parameters<Parameters<DurableBackend["transact"]>[1]>[0]["enqueue"]>[0]["payload"]) =>
    backend.transact({ runId: RUN }, (transaction) => transaction.enqueue({ runId: RUN, workflowId: "flow", workflowVersion: "1.0.0", payload }));
  const work = async (abandonAfterMs?: number): Promise<JobSettlement | undefined> => {
    const job = (await backend.queue.claim({ workerId: "worker.a", leaseMs: 60_000 }))!;
    const running = backend.runLeased(job, () => executeJob(job, { app, backend, workflow: () => workflow, executor: { id: "worker:worker.a", type: "service" }, maxRetries: 3, retryBaseMs: 0, retryMaxMs: 0 }));
    if (abandonAfterMs === undefined) return running;
    running.catch(() => undefined);
    await new Promise((done) => setTimeout(done, abandonAfterMs));
    await pool.query("UPDATE aao.jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE project_id = $1 AND state = 'leased'", [projectId]);
    return undefined;
  };
  const proposal = { schemaVersion: 1, kind: "governed_external_action", toolRef: TOOL, operation: "crm.update", target: { system: "crm", resourceType: "account", resourceId: "a1" }, arguments: { status: "gold" }, providerIdempotency, ...(typeof target === "string" ? { providerPreconditions: { version: 3 } } : {}) };
  await backend.transact({ runId: RUN }, (transaction) => transaction.enqueue({ runId: RUN, workflowId: "flow", workflowVersion: "1.0.0", payload: { kind: "start", values: {} } }));
  const first = (await backend.queue.claim({ workerId: "worker.a", leaseMs: 60_000 }))!;
  await backend.runLeased(first, async () => { await app.prepareWorkflow(workflow).execute({ runId: RUN, initialState: { runId: RUN, revision: 0, values: { proposal } } }); return { state: "done" }; });
  const approvalId = (await backend.snapshot()).approvals.list!()[0]!.approvalId;
  await backend.transact({ approvalId }, async (transaction) => {
    app.approvals.approve(approvalId, bob);
    await transaction.enqueue({ runId: RUN, workflowId: "flow", workflowVersion: "1.0.0", payload: { kind: "resume", trigger: "approval", approvalId } });
  });
  return { written, work, enqueue, status: async () => (await backend.store.getLatestCheckpoint(RUN))!.executionSnapshot.run.status, sequence: async () => (await backend.store.getLatestCheckpoint(RUN))!.sequence };
}
const notApplied = async (): Promise<ToolReconcileResult> => ({ status: "not_applied" });
/** The provider answered, but without the proof that `verified: true` stands for. */
const LOST: ToolHandlerResult = { ok: true, output: {} };

describe("a lost answer from a target without a version check or idempotency key", () => {
  it("is parked, and a person can still repeat the write", async () => {
    const { written, work, enqueue, status, sequence } = await world(false, notApplied, [LOST]);
    expect(await work()).toMatchObject({ state: "retry", code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await work()).toEqual({ state: "parked", code: "DURABILITY_RETRY_UNPROTECTED" });
    expect(written).toHaveLength(1);
    await enqueue({ kind: "retry", fromSequence: await sequence() });
    expect(await work()).toEqual({ state: "done" });
    expect([written.length, await status()]).toEqual([2, "COMPLETED"]);
  });

  it("is parked after a crash during the call too, and a person can continue it, for one attempt", async () => {
    const { written, work, enqueue, status, sequence } = await world(false, notApplied, ["crash", "crash"]);
    await work(500);
    expect(await work()).toEqual({ state: "parked", code: "DURABILITY_RETRY_UNPROTECTED" });
    expect([written.length, await status()]).toEqual([1, "RUNNING"]);
    // The status cannot say what happened. The Run and its job together can.
    const [run, job] = [(await inspectDurableRun(backend.store, RUN))!, (await backend.queue.latest([RUN])).get(RUN)!];
    expect([runCondition(run, job), runCondition(run, { state: "leased" }), runCondition(run, undefined)]).toEqual(["interrupted_write", undefined, undefined]);

    // The worker that carries out the person's request stops too. Its successor must not write on that same request.
    await enqueue({ kind: "retry", fromSequence: await sequence() });
    await work(500);
    expect(written).toHaveLength(2);
    expect(await work()).toEqual({ state: "parked", code: "DURABILITY_RETRY_UNPROTECTED" });
    expect(written).toHaveLength(2);

    // The bound on repeating one interrupted step holds for a person too.
    await enqueue({ kind: "retry", fromSequence: await sequence() });
    expect(await work()).toEqual({ state: "parked", code: "DURABILITY_RECOVERY_REPLAY_EXHAUSTED" });
    expect(written).toHaveLength(2);
    const { events, valid } = await backend.readAudit([RUN]);
    expect(valid).toBe(true);
    expect(events.filter((event) => event.type === "run.external_retry.requested")).toMatchObject([{ actor: { id: alice.id }, payload: { retry: 1, basis: "verified_not_applied" } }]);
  });

  it("is not repeated for a person either while the target cannot be read", async () => {
    let answer: ToolReconcileResult = { status: "not_applied" };
    const { written, work, enqueue, sequence } = await world(false, async () => answer, ["crash", "crash"]);
    await work(500);
    await work();
    await enqueue({ kind: "retry", fromSequence: await sequence() });
    await work(500);
    answer = { status: "indeterminate" };
    expect(await work()).toMatchObject({ state: "retry", code: "DURABILITY_RETRY_OUTCOME_UNKNOWN" });
    expect(written).toHaveLength(2);
  });
});

describe("preconditions in a proposal (ADR-054)", () => {
  it("protect nothing by themselves: the write is parked", async () => {
    const { written, work } = await world("claimed", notApplied, [LOST]);
    expect(await work()).toMatchObject({ state: "retry", code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await work()).toEqual({ state: "parked", code: "DURABILITY_RETRY_UNPROTECTED" });
    expect(written).toHaveLength(1);
  });

  it("allow the worker to repeat the write once the Tool declares that its target enforces them", async () => {
    const { written, work, status } = await world("conditional", notApplied, [LOST]);
    expect(await work()).toMatchObject({ state: "retry", code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await work()).toEqual({ state: "done" });
    expect([written.length, await status()]).toEqual([2, "COMPLETED"]);
  });
});

describe("a lost answer from a protected target", () => {
  it("is repeated by the worker once a read shows that the change is not there", async () => {
    const { written, work, status } = await world(true, notApplied, [LOST]);
    expect(await work()).toMatchObject({ state: "retry", code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await work()).toEqual({ state: "done" });
    expect([written.length, await status()]).toEqual([2, "COMPLETED"]);
  });

  it("is not repeated while the target cannot be read", async () => {
    const { written, work } = await world(true, async () => ({ status: "indeterminate" }), [LOST]);
    expect(await work()).toMatchObject({ state: "retry", code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await work()).toMatchObject({ state: "retry", code: "DURABILITY_RETRY_OUTCOME_UNKNOWN" });
    expect(written).toHaveLength(1);
  });
});
