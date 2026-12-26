import { emitAuditSafely, type AuditEvent, type AuditEventDraft, type TraceEventDraft } from "@aao/contracts";
import { DurabilityError, LOCAL_TENANT, jobCode, type DurabilityStore, type DurableBackend, type DurableJob, type DurableTransaction, type JobLease, type JobSettlement, type RemoteDeliveryRecord } from "@aao/durability";
import { createAuditRecorder, createTraceRecorder } from "@aao/observability";
import { ApprovalBuffer } from "./approvals.js";
import { createDatabase, createPool, dbJobId, type Database, type PoolOptions, type Scope, type Tx } from "./database.js";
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

/** The shared Postgres backend (ADR-051) of a single-operator installation. It uses the tenant `default`. */
export function createPostgresBackend(options: PostgresBackendOptions): DurableBackend {
  const pool = createPool(options);
  return backendOn(createDatabase(pool, LOCAL_TENANT, options.projectId, options.onDatabaseError), { check: () => assertSchema(pool), close: () => pool.end() });
}

/** One database for Run state, Approvals, evidence, and jobs, seen as one tenant. */
export function backendOn(database: Database, { check, close }: Pick<DurableBackend, "check" | "close">): DurableBackend {
  const { tenantId, projectId } = database;
  const auditStore = createPostgresAuditStore(database);
  const traceStore = createPostgresTraceStore(database);

  /** Fresh recorders per unit of work, so a rolled-back event never counts as stored. */
  const scopeFor = (runId: string, lease?: JobLease): Scope => ({
    runId,
    ...(lease ? { lease } : {}),
    approvals: new ApprovalBuffer(tenantId, projectId, (tx) => loadApprovals(tx, tenantId, projectId, { runId })),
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
      "SELECT worker_id, attempt, lease_epoch, reclaimed_from_worker_id, occurred_at FROM aao.job_events WHERE tenant_id = $1 AND job_id = $2 AND type = 'reclaimed' ORDER BY job_event_id", [tenantId, dbJobId(job.jobId)]);
    if (rows.length === 0) return;
    // A Trace starts with `run.started`. If the lost worker never got that far, only Audit reports the takeover.
    const traced = (await tx.query("SELECT 1 FROM aao.trace_events WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 LIMIT 1", [tenantId, projectId, job.runId])).rowCount === 1;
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
    await tx.query(`UPDATE aao.jobs SET state = $3, lease_expires_at = NULL, retry_count = retry_count + $4, last_error_code = CASE WHEN $7 THEN last_error_code ELSE $5 END,
      available_at = clock_timestamp() + $6 * interval '1 millisecond', updated_at = clock_timestamp() WHERE tenant_id = $1 AND job_id = $2`,
      [tenantId, id, state, settlement.state === "retry" ? 1 : 0, code, settlement.state === "retry" ? settlement.delayMs : 0, settlement.state === "release"]);
    await recordJobEvent(tx, tenantId, settlement.state === "release" ? "released" : settlement.state, id, code);
    if (settlement.state === "parked") {
      emitAuditSafely(audit, { type: "run.execution.parked", runId: job.runId, actor: { id: job.workerId!, type: "service" }, target: { kind: "run", runId: job.runId }, key: { jobId: job.jobId, leaseEpoch: job.leaseEpoch }, payload: { jobId: job.jobId, workerId: job.workerId!, attempt: job.attempt, leaseEpoch: job.leaseEpoch, code: code! } });
    }
  }

  const transactionFor = (runId: string, tx: Tx): DurableTransaction => ({
    enqueue: async (job) => {
      if (job.runId !== runId) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      return enqueue(tx, tenantId, projectId, job);
    },
    activeJobs: () => activeJobs(tx, tenantId, projectId, runId),
    startOnce: async ({ requesterId, keyHash, digest }) => {
      if ((await tx.query("INSERT INTO aao.run_requests (tenant_id, project_id, requester_id, key_hash, digest, run_id) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING", [tenantId, projectId, requesterId, keyHash, digest, runId])).rowCount === 1) return { runId, first: true };
      const { rows: [earlier] } = await tx.query<{ digest: string; run_id: string }>("SELECT digest, run_id FROM aao.run_requests WHERE tenant_id = $1 AND project_id = $2 AND requester_id = $3 AND key_hash = $4", [tenantId, projectId, requesterId, keyHash]);
      if (earlier?.digest !== digest) throw new DurabilityError("DURABILITY_CONFLICT");
      return { runId: earlier.run_id, first: false };
    },
    consumeRemoteToken: async (tokenId, expiresAt) => {
      // An expired link is refused by its own expiry, so its marker is no longer needed.
      await tx.query("DELETE FROM aao.remote_tokens WHERE tenant_id = $1 AND project_id = $2 AND expires_at < clock_timestamp() - interval '1 day'", [tenantId, projectId]);
      return (await tx.query("INSERT INTO aao.remote_tokens (tenant_id, project_id, token_id, expires_at) VALUES ($1, $2, $3, to_timestamp($4::double precision / 1000)) ON CONFLICT DO NOTHING", [tenantId, projectId, tokenId, expiresAt])).rowCount === 1;
    },
  });

  return Object.freeze<DurableBackend>({
    kind: "postgres",
    tenantId,
    store: createPostgresStore(database, scopedApprovals(database)),
    trace,
    audit,
    queue: createPostgresQueue(database),
    remote: Object.freeze({
      isTokenUsed: async (tokenId: string) => (await database.read().query("SELECT 1 FROM aao.remote_tokens WHERE tenant_id = $1 AND project_id = $2 AND token_id = $3", [tenantId, projectId, tokenId])).rowCount === 1,
      recordDelivery: async (delivery: RemoteDeliveryRecord) => {
        await database.read().query("INSERT INTO aao.remote_deliveries (tenant_id, project_id, approval_id, delivery, reviewer_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, project_id, approval_id, reviewer_id) DO UPDATE SET delivery = EXCLUDED.delivery, updated_at = clock_timestamp()", [tenantId, projectId, delivery.approvalId, JSON.stringify(delivery), delivery.reviewerId]);
      },
      readDeliveries: async (approvalId: string) => (await database.read().query<{ delivery: RemoteDeliveryRecord }>("SELECT delivery FROM aao.remote_deliveries WHERE tenant_id = $1 AND project_id = $2 AND approval_id = $3 ORDER BY updated_at DESC", [tenantId, projectId, approvalId])).rows.map((row) => row.delivery),
    }),
    check,

    async snapshot(scope): Promise<DurabilityStore> {
      const buffer = new ApprovalBuffer(tenantId, projectId, (tx) => loadApprovals(tx, tenantId, projectId, scope));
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
        const { rows: [row] } = await database.read().query<{ run_id: string }>("SELECT run_id FROM aao.approvals WHERE tenant_id = $1 AND project_id = $2 AND approval_id = $3", [tenantId, projectId, (target as { approvalId: string }).approvalId]);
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
          if (error instanceof DurabilityError && (error.code === "DURABILITY_LEASE_LOST" || error.code === "DURABILITY_STORE_VERSION")) throw error;
          // Never settle a job whose evidence is incomplete. The next attempt continues from what was stored.
          return wanted.state === "retry" || wanted.state === "release" ? wanted : { state: "retry" as const, code: "DURABILITY_IO_FAILED", delayMs: EVIDENCE_RETRY_MS };
        }
      });
      await database.open(scopeFor(job.runId, lease), (tx) => settle(tx, job, settlement), true);
      return settlement;
    },
    close,
  });
}
