import { emitAuditSafely, type AuditEvent, type AuditEventDraft, type TraceEventDraft } from "@aao/contracts";
import { DurabilityError, jobCode, type DurabilityStore, type DurableBackend, type DurableJob, type DurableTransaction, type JobLease, type JobSettlement, type RemoteDeliveryRecord } from "@aao/durability";
import { createAuditRecorder, createTraceRecorder } from "@aao/observability";
import { ApprovalBuffer } from "./approvals.js";
import { createDatabase, createPool, dbJobId, type PoolOptions, type Scope, type Tx } from "./database.js";
import { createPostgresAuditStore, createPostgresTraceStore } from "./evidence.js";
import { assertSchema } from "./migrate.js";
import { activeJobs, createPostgresQueue, enqueue, recordJobEvent } from "./queue.js";
import { createPostgresStore, loadApprovals, scopedApprovals } from "./store.js";

export interface PostgresBackendOptions extends PoolOptions {
  /** Scopes every row. Two projects can share one database. */
  projectId: string;
}

/** How long to wait before another attempt when the job's own last evidence could not be stored. */
const EVIDENCE_RETRY_MS = 1_000;

/** The shared Postgres backend (ADR-051): one database for Run state, Approvals, evidence, and jobs. */
export function createPostgresBackend(options: PostgresBackendOptions): DurableBackend {
  const { projectId } = options;
  const pool = createPool(options);
  const database = createDatabase(pool, projectId, options.onDatabaseError);
  const auditStore = createPostgresAuditStore(database);
  const traceStore = createPostgresTraceStore(database);

  /** Fresh recorders per unit of work, so a rolled-back event never counts as stored. */
  const scopeFor = (runId: string, lease?: JobLease): Scope => ({
    runId,
    ...(lease ? { lease } : {}),
    approvals: new ApprovalBuffer(projectId, (tx) => loadApprovals(tx, projectId, runId)),
    audit: createAuditRecorder({ store: auditStore }),
    trace: createTraceRecorder({ store: traceStore }),
    pending: new Set(),
    touched: { value: false },
    state: {},
  });
  const emit = (runId: string, send: (scope: Scope) => Promise<void> | void): Promise<void> => {
    const scope = database.scope();
    // Evidence belongs to a unit of work. Without one there is no Run lock and no lease, so nothing is stored.
    if (!scope || scope.runId !== runId) return Promise.resolve();
    const stored = Promise.resolve(send(scope));
    scope.touched.value = true;
    scope.pending.add(stored);
    return stored.finally(() => { scope.pending.delete(stored); });
  };
  const audit = Object.freeze({ emit: (draft: AuditEventDraft) => emit(draft.runId, (scope) => scope.audit.emit(draft)) });
  const trace = Object.freeze({ emit: (draft: TraceEventDraft) => emit(draft.runId, (scope) => scope.trace.emit(draft)) });

  /** Reports every takeover of this job so far. Reporting one again changes nothing, so a crash here loses none. */
  async function reportTakeovers(tx: Tx, job: DurableJob): Promise<void> {
    const { rows } = await tx.query<{ worker_id: string; attempt: number; lease_epoch: string; reclaimed_from_worker_id: string; occurred_at: Date }>(
      "SELECT worker_id, attempt, lease_epoch, reclaimed_from_worker_id, occurred_at FROM aao.job_events WHERE job_id = $1 AND type = 'reclaimed' ORDER BY job_event_id", [dbJobId(job.jobId)]);
    if (rows.length === 0) return;
    // A Trace starts with `run.started`. If the lost worker never got that far, only Audit reports the takeover.
    const traced = (await tx.query("SELECT 1 FROM aao.trace_events WHERE project_id = $1 AND run_id = $2 LIMIT 1", [projectId, job.runId])).rowCount === 1;
    for (const row of rows) {
      const payload = { jobId: job.jobId, workerId: row.worker_id, reclaimedFromWorkerId: row.reclaimed_from_worker_id, attempt: row.attempt, leaseEpoch: Number(row.lease_epoch) };
      const key = { jobId: job.jobId, leaseEpoch: payload.leaseEpoch };
      emitAuditSafely(audit, { type: "run.execution.reclaimed", runId: job.runId, actor: { id: row.worker_id, type: "service" }, target: { kind: "run", runId: job.runId }, occurredAt: row.occurred_at.toISOString(), key, payload });
      if (traced) await trace.emit({ type: "run.reclaimed", runId: job.runId, workflowId: job.workflowId, workflowVersion: job.workflowVersion, span: { kind: "run" }, key, payload });
    }
  }

  async function settle(tx: Tx, job: DurableJob, settlement: JobSettlement): Promise<void> {
    const id = dbJobId(job.jobId);
    const code = "code" in settlement ? jobCode(settlement.code) : null;
    const state = settlement.state === "retry" || settlement.state === "release" ? "queued" : settlement.state;
    await tx.query(`UPDATE aao.jobs SET state = $2, lease_expires_at = NULL, retry_count = retry_count + $3, last_error_code = CASE WHEN $6 THEN last_error_code ELSE $4 END,
      available_at = clock_timestamp() + $5 * interval '1 millisecond', updated_at = clock_timestamp() WHERE job_id = $1`,
      [id, state, settlement.state === "retry" ? 1 : 0, code, settlement.state === "retry" ? settlement.delayMs : 0, settlement.state === "release"]);
    await recordJobEvent(tx, settlement.state === "release" ? "released" : settlement.state, id, code);
    if (settlement.state === "parked") {
      emitAuditSafely(audit, { type: "run.execution.parked", runId: job.runId, actor: { id: job.workerId!, type: "service" }, target: { kind: "run", runId: job.runId }, key: { jobId: job.jobId, leaseEpoch: job.leaseEpoch }, payload: { jobId: job.jobId, workerId: job.workerId!, attempt: job.attempt, leaseEpoch: job.leaseEpoch, code: code! } });
    }
  }

  const transactionFor = (runId: string, tx: Tx): DurableTransaction => ({
    enqueue: async (job) => {
      if (job.runId !== runId) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      return enqueue(tx, projectId, job);
    },
    activeJobs: () => activeJobs(tx, projectId, runId),
    consumeRemoteToken: async (tokenId, expiresAt) => {
      // An expired link is refused by its own expiry, so its marker is no longer needed.
      await tx.query("DELETE FROM aao.remote_tokens WHERE project_id = $1 AND expires_at < clock_timestamp() - interval '1 day'", [projectId]);
      return (await tx.query("INSERT INTO aao.remote_tokens (project_id, token_id, expires_at) VALUES ($1, $2, to_timestamp($3::double precision / 1000)) ON CONFLICT DO NOTHING", [projectId, tokenId, expiresAt])).rowCount === 1;
    },
  });

  return Object.freeze<DurableBackend>({
    kind: "postgres",
    store: createPostgresStore(database, scopedApprovals(database)),
    trace,
    audit,
    queue: createPostgresQueue(database),
    remote: Object.freeze({
      isTokenUsed: async (tokenId: string) => (await database.read().query("SELECT 1 FROM aao.remote_tokens WHERE project_id = $1 AND token_id = $2", [projectId, tokenId])).rowCount === 1,
      recordDelivery: async (delivery: RemoteDeliveryRecord) => {
        await database.read().query("INSERT INTO aao.remote_deliveries (project_id, approval_id, delivery) VALUES ($1, $2, $3) ON CONFLICT (project_id, approval_id) DO UPDATE SET delivery = EXCLUDED.delivery, updated_at = clock_timestamp()", [projectId, delivery.approvalId, JSON.stringify(delivery)]);
      },
      readDelivery: async (approvalId: string) => (await database.read().query<{ delivery: RemoteDeliveryRecord }>("SELECT delivery FROM aao.remote_deliveries WHERE project_id = $1 AND approval_id = $2", [projectId, approvalId])).rows[0]?.delivery,
    }),
    check: () => assertSchema(pool),

    async snapshot(): Promise<DurabilityStore> {
      const buffer = new ApprovalBuffer(projectId, (tx) => loadApprovals(tx, projectId));
      await buffer.load(database.read());
      const refuse = (): never => { throw new DurabilityError("DURABILITY_INVALID_INPUT"); };
      return createPostgresStore(database, Object.freeze({ get: (id: string) => buffer.get(id), list: () => buffer.list(), create: refuse, compareAndSetResolution: refuse }));
    },
    readTrace: (runId) => traceStore.getRunTrace(runId),
    async readAudit(runIds) {
      const events: AuditEvent[] = [];
      let valid = true;
      for (const runId of runIds) {
        const streamId = `run:${runId}`;
        try {
          if (!(await auditStore.verifyStream(streamId)).valid) valid = false;
          events.push(...await auditStore.getStream(streamId));
        } catch { valid = false; }
      }
      return { events, valid };
    },

    async transact(target, work) {
      let runId = "runId" in target ? target.runId : undefined;
      if (runId === undefined) {
        const { rows: [row] } = await database.read().query<{ run_id: string }>("SELECT run_id FROM aao.approvals WHERE project_id = $1 AND approval_id = $2", [projectId, (target as { approvalId: string }).approvalId]);
        if (!row) throw new DurabilityError("DURABLE_RUN_NOT_FOUND");
        runId = row.run_id;
      }
      // One decision at a time: a nested call would commit apart from the outer one.
      if (database.scope()) throw new DurabilityError("DURABLE_RUN_BUSY");
      return database.open(scopeFor(runId), (tx) => work(transactionFor(runId, tx)), true);
    },

    async runLeased(job, work) {
      if (!job.workerId || database.scope()) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      const lease: JobLease = { jobId: job.jobId, workerId: job.workerId, leaseEpoch: job.leaseEpoch };
      const scope = scopeFor(job.runId, lease);
      await database.open(scope, (tx) => reportTakeovers(tx, job), true);
      const settlement = await database.run(scope, async () => {
        const wanted = await work();
        try {
          // Stores what is still open: evidence, and an Approval that changed after the last checkpoint.
          await database.write(job.runId, "scope", async () => undefined);
          return wanted;
        } catch (error) {
          if (error instanceof DurabilityError && error.code === "DURABILITY_LEASE_LOST") throw error;
          // Never settle a job whose evidence is incomplete. The next attempt continues from what was stored.
          return wanted.state === "retry" || wanted.state === "release" ? wanted : { state: "retry" as const, code: "DURABILITY_IO_FAILED", delayMs: EVIDENCE_RETRY_MS };
        }
      });
      await database.open(scopeFor(job.runId, lease), (tx) => settle(tx, job, settlement), true);
      return settlement;
    },
    close: () => pool.end(),
  });
}
