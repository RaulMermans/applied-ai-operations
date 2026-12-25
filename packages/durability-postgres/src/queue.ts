import type { QueryResultRow } from "pg";
import { PrincipalSchema, type Principal } from "@aao/contracts";
import { DurabilityError, DurableJobPayloadSchema, LOCAL_TENANT, type DurableJob, type DurableJobRequest, type JobQueue } from "@aao/durability";
import { ACTIVE_LEASE, jobIdOf, leaseValues, type Database, type Tx } from "./database.js";

interface JobRow extends QueryResultRow {
  job_id: string; run_id: string; workflow_id: string; workflow_version: string; payload: unknown;
  state: DurableJob["state"]; attempt: number; retry_count: number; lease_epoch: string; worker_id: string | null; lease_expires_at: Date | null;
  reclaimed_from_worker_id: string | null; available_at: Date; last_error_code: string | null; requester_id: string | null; requester_type: Principal["type"] | null; created_at: Date; updated_at: Date;
}

function jobOf(row: JobRow): DurableJob {
  const payload = DurableJobPayloadSchema.safeParse(row.payload);
  if (!payload.success) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
  return {
    jobId: jobIdOf(row.job_id), runId: row.run_id, workflowId: row.workflow_id, workflowVersion: row.workflow_version, payload: payload.data,
    state: row.state, attempt: row.attempt, retryCount: row.retry_count, leaseEpoch: Number(row.lease_epoch),
    ...(row.requester_id ? { requester: { id: row.requester_id, type: row.requester_type! } } : {}),
    ...(row.worker_id ? { workerId: row.worker_id } : {}),
    ...(row.lease_expires_at ? { leaseExpiresAt: row.lease_expires_at.toISOString() } : {}),
    ...(row.reclaimed_from_worker_id ? { reclaimedFromWorkerId: row.reclaimed_from_worker_id } : {}),
    availableAt: row.available_at.toISOString(),
    ...(row.last_error_code ? { lastErrorCode: row.last_error_code } : {}),
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

/** Appends the job's current values to its history. Always in the transaction that changed the job. */
export const recordJobEvent = (tx: Tx, tenantId: string, type: string, jobId: string, code: string | null = null) => tx.query(
  "INSERT INTO aao.job_events (tenant_id, project_id, job_id, run_id, type, worker_id, attempt, lease_epoch, reclaimed_from_worker_id, code) SELECT tenant_id, project_id, job_id, run_id, $3, worker_id, attempt, lease_epoch, CASE WHEN $3 = 'reclaimed' THEN reclaimed_from_worker_id END, $4 FROM aao.jobs WHERE tenant_id = $1 AND job_id = $2", [tenantId, jobId, type, code]);

export async function enqueue(tx: Tx, tenantId: string, projectId: string, request: DurableJobRequest): Promise<DurableJob> {
  const payload = DurableJobPayloadSchema.safeParse(request.payload);
  if (!payload.success) throw new DurabilityError("DURABILITY_INVALID_INPUT");
  // The stored Run is the truth. The request only names the requester of a Run that does not exist yet.
  const { rows: [run] } = await tx.query<{ requester: unknown }>("SELECT manifest -> 'requester' AS requester FROM aao.runs WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3", [tenantId, projectId, request.runId]);
  const requester = PrincipalSchema.optional().safeParse(run ? run.requester ?? undefined : request.requester);
  if (!requester.success || (!requester.data && tenantId !== LOCAL_TENANT)) throw new DurabilityError("DURABILITY_INVALID_INPUT");
  const { rows: [row] } = await tx.query<JobRow>("INSERT INTO aao.jobs (tenant_id, project_id, run_id, workflow_id, workflow_version, kind, payload, requester_id, requester_type) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING *", [tenantId, projectId, request.runId, request.workflowId, request.workflowVersion, payload.data.kind, JSON.stringify(payload.data), requester.data?.id ?? null, requester.data?.type ?? null]);
  // The only constraint a new job can meet is one start per Run.
  if (!row) throw new DurabilityError("DURABLE_RUN_ALREADY_EXISTS");
  await recordJobEvent(tx, tenantId, "enqueued", row.job_id);
  return jobOf(row);
}

export async function activeJobs(tx: Tx, tenantId: string, projectId: string, runId: string): Promise<DurableJob[]> {
  return (await tx.query<JobRow>("SELECT * FROM aao.jobs WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 AND state IN ('queued', 'leased') ORDER BY job_id", [tenantId, projectId, runId])).rows.map(jobOf);
}

/**
 * The queue is a table in the same database as the Run (ADR-051). Lease times
 * come from the database clock, so worker clocks do not matter.
 */
export function createPostgresQueue(database: Database): JobQueue {
  const { tenantId, projectId } = database;
  return Object.freeze({
    async claim({ workerId, leaseMs }: { workerId: string; leaseMs: number }) {
      return database.transaction(async (tx) => {
        // SKIP LOCKED lets workers claim side by side. Only the oldest open job of a Run is a candidate.
        const { rows: [row] } = await tx.query<JobRow & { taken_over: boolean }>(`
          WITH next AS MATERIALIZED (
            SELECT job_id, state AS previous_state, worker_id AS previous_worker FROM aao.jobs AS candidate
            WHERE tenant_id = $1 AND project_id = $2
              AND ((state = 'queued' AND available_at <= clock_timestamp()) OR (state = 'leased' AND lease_expires_at <= clock_timestamp()))
              AND NOT EXISTS (SELECT 1 FROM aao.jobs AS other WHERE other.tenant_id = $1 AND other.project_id = $2 AND other.run_id = candidate.run_id AND other.job_id <> candidate.job_id
                AND (other.state = 'leased' OR (other.state = 'queued' AND other.job_id < candidate.job_id)))
            ORDER BY available_at, job_id LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED)
          UPDATE aao.jobs AS job SET state = 'leased', worker_id = $3, attempt = attempt + 1, lease_epoch = lease_epoch + 1,
            lease_expires_at = clock_timestamp() + $4 * interval '1 millisecond', updated_at = clock_timestamp(),
            reclaimed_from_worker_id = CASE WHEN next.previous_state = 'leased' THEN next.previous_worker END
          FROM next WHERE job.tenant_id = $1 AND job.job_id = next.job_id RETURNING job.*, next.previous_state = 'leased' AS taken_over`, [tenantId, projectId, workerId, leaseMs]);
        if (!row) return undefined;
        await recordJobEvent(tx, tenantId, row.taken_over ? "reclaimed" : "claimed", row.job_id);
        return jobOf(row);
      });
    },
    async heartbeat(lease: { jobId: string; workerId: string; leaseEpoch: number }, leaseMs: number) {
      return (await database.read().query(`UPDATE aao.jobs SET lease_expires_at = clock_timestamp() + $5 * interval '1 millisecond', updated_at = clock_timestamp() WHERE ${ACTIVE_LEASE}`, [...leaseValues(tenantId, lease), leaseMs])).rowCount === 1;
    },
    async release(lease: { jobId: string; workerId: string; leaseEpoch: number }) {
      return database.transaction(async (tx) => {
        const { rows: [row] } = await tx.query<{ job_id: string }>(`UPDATE aao.jobs SET state = 'queued', lease_expires_at = NULL, available_at = clock_timestamp(), updated_at = clock_timestamp() WHERE ${ACTIVE_LEASE} RETURNING job_id`, leaseValues(tenantId, lease));
        if (!row) return false;
        await recordJobEvent(tx, tenantId, "released", row.job_id);
        return true;
      });
    },
    async latest(runIds?: readonly string[]) {
      const { rows } = await database.read().query<JobRow>(`SELECT DISTINCT ON (run_id) * FROM aao.jobs WHERE tenant_id = $1 AND project_id = $2 ${runIds ? "AND run_id = ANY($3)" : ""} ORDER BY run_id, job_id DESC`, runIds ? [tenantId, projectId, runIds] : [tenantId, projectId]);
      return new Map(rows.map((row) => [row.run_id, jobOf(row)]));
    },
  });
}
