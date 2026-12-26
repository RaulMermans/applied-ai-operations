import type { ZodType } from "zod";
import type { ApprovalRepository } from "@aao/approval";
import { ApprovalIdSchema, ExternalActionRecordSchema, RunIdSchema, isJsonSafe, isoTimestampSchema, type ApprovalRecord } from "@aao/contracts";
import { CancellationRecordSchema, DurabilityError, DurableCheckpointSchema, DurableOperationSchema, MAX_RECOVERY_REPLAYS, RunManifestSchema, type ApprovalScope, type DurabilityStore, type DurableOperation } from "@aao/durability";
import { parseNodeAttemptOutcome } from "@aao/runtime";
import { validRecord } from "./approvals.js";
import { dbJobId, type Database, type Tx } from "./database.js";

const MAX_ENUMERATION = 10_000;

function parse<T>(schema: ZodType<T>, value: unknown, code: "DURABILITY_INVALID_INPUT" | "DURABILITY_CORRUPT_STATE"): T {
  const parsed = isJsonSafe(value) ? schema.safeParse(value) : undefined;
  if (!parsed?.success) throw new DurabilityError(code);
  return parsed.data;
}
const input = <T>(schema: ZodType<T>, value: unknown): T => parse(schema, value, "DURABILITY_INVALID_INPUT");
const stored = <T>(schema: ZodType<T>, value: unknown): T => parse(schema, value, "DURABILITY_CORRUPT_STATE");

function operationKey(operationId: string): [step: number, attempt: number] {
  const match = /^op\.s([1-9][0-9]{0,8})\.a([1-9][0-9]{0,2})$/.exec(operationId);
  if (!match) throw new DurabilityError("DURABILITY_INVALID_INPUT");
  return [Number(match[1]), Number(match[2])];
}

export async function loadApprovals(tx: Tx, tenantId: string, projectId: string, scope: ApprovalScope | Record<string, never> = {}): Promise<ApprovalRecord[]> {
  const [column, value] = "runId" in scope ? ["run_id", scope.runId] : "approvalId" in scope ? ["approval_id", scope.approvalId] : "status" in scope ? ["status", scope.status] : [];
  const { rows } = await tx.query<{ approval_id: string; run_id: string; status: string; approval: unknown }>(`SELECT approval_id, run_id, status, approval FROM aao.approvals WHERE tenant_id = $1 AND project_id = $2 ${column ? `AND ${column} = $3` : ""} LIMIT ${MAX_ENUMERATION + 1}`, column ? [tenantId, projectId, value] : [tenantId, projectId]);
  if (rows.length > MAX_ENUMERATION) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
  return rows.map((row) => {
    const record = validRecord(row.approval, "DURABILITY_CORRUPT_STATE");
    if (record.approvalId !== row.approval_id || record.runId !== row.run_id || record.status !== row.status) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
    return record;
  });
}

/**
 * The Postgres `DurabilityStore`. It follows the file store rule for rule:
 * the same validation, compare-and-set checks, and failure codes. Only the
 * single-writer lock differs. Here a leased, fenced job owns the Run.
 */
export function createPostgresStore(database: Database, approvals: ApprovalRepository): DurabilityStore {
  const { tenantId, projectId } = database;
  const id = (runId: string): string => {
    if (!RunIdSchema.safeParse(runId).success) throw new DurabilityError("DURABILITY_INVALID_INPUT");
    return runId;
  };
  const manifestOf = async (tx: Tx, runId: string) => {
    const { rows: [row] } = await tx.query<{ manifest: unknown }>("SELECT manifest FROM aao.runs WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3", [tenantId, projectId, id(runId)]);
    if (!row) return undefined;
    const manifest = stored(RunManifestSchema, row.manifest);
    if (manifest.runId !== runId) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
    return manifest;
  };
  const existing = async (tx: Tx, runId: string) => {
    const manifest = await manifestOf(tx, runId);
    if (!manifest) throw new DurabilityError("DURABLE_RUN_NOT_FOUND");
    return manifest;
  };
  const latest = async (tx: Tx, runId: string) => {
    const manifest = await manifestOf(tx, runId);
    if (!manifest) return undefined;
    const { rows: [row] } = await tx.query<{ checkpoint: unknown; sequence: number; total: number }>(
      "SELECT checkpoint, sequence, (SELECT count(*)::integer FROM aao.checkpoints WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3) AS total FROM aao.checkpoints WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 ORDER BY sequence DESC LIMIT 1", [tenantId, projectId, runId]);
    // The primary key makes sequences unique, so a full count means that the chain has no gap.
    if (!row || row.total !== row.sequence + 1) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
    const checkpoint = stored(DurableCheckpointSchema, row.checkpoint);
    if (checkpoint.sequence !== row.sequence || checkpoint.runId !== runId || checkpoint.planFingerprint !== manifest.planFingerprint || checkpoint.workflowId !== manifest.workflowId || checkpoint.workflowVersion !== manifest.workflowVersion || checkpoint.executionSnapshot.run.createdAt !== manifest.createdAt) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
    return checkpoint;
  };
  const operationOf = (row: { step: number; attempt: number; status: string; replay_count: number; operation: unknown }, runId: string): DurableOperation => {
    const operation = stored(DurableOperationSchema, row.operation);
    if (operation.runId !== runId || operation.step !== row.step || operation.attempt !== row.attempt || operation.status !== row.status || operation.recoveryReplayCount !== row.replay_count) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
    return operation;
  };
  const OPERATION = "SELECT step, attempt, status, replay_count, operation FROM aao.operations WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3";
  /** Read, check, and replace one operation under the Run lock. */
  const changeOperation = (runId: string, operationId: string, change: (operation: DurableOperation) => DurableOperation) => database.write(id(runId), "lease", async (tx) => {
    const [step, attempt] = operationKey(operationId);
    await existing(tx, runId);
    const { rows: [row] } = await tx.query<Parameters<typeof operationOf>[0]>(`${OPERATION} AND step = $4 AND attempt = $5`, [tenantId, projectId, runId, step, attempt]);
    if (!row) throw new DurabilityError("DURABILITY_CONFLICT");
    const next = input(DurableOperationSchema, change(operationOf(row, runId)));
    await tx.query("UPDATE aao.operations SET status = $6, replay_count = $7, operation = $8 WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 AND step = $4 AND attempt = $5", [tenantId, projectId, runId, step, attempt, next.status, next.recoveryReplayCount, JSON.stringify(next)]);
  });
  const cancellationOf = async (tx: Tx, runId: string) => {
    const { rows: [row] } = await tx.query<{ cancellation: unknown }>("SELECT cancellation FROM aao.cancellations WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3", [tenantId, projectId, runId]);
    if (!row) return undefined;
    const record = stored(CancellationRecordSchema, row.cancellation);
    if (record.runId !== runId) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
    return record;
  };

  const store: DurabilityStore = {
    approvals,
    atomically: (runId, work) => database.write(runId, "lease", () => work()),
    assertLease: (runId) => database.write(runId, "lease", async () => undefined),

    async createRun(manifest, initialCheckpoint) {
      const run = input(RunManifestSchema, manifest);
      const checkpoint = input(DurableCheckpointSchema, initialCheckpoint);
      if (checkpoint.sequence !== 0 || checkpoint.runId !== run.runId || checkpoint.planFingerprint !== run.planFingerprint || checkpoint.executionSnapshot.run.createdAt !== run.createdAt) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      await database.write(run.runId, "lease", async (tx) => {
        // The job names who asked for this Run. A host that acts as anyone else cannot create it.
        const { rows: [job] } = await tx.query<{ requester_id: string | null; requester_type: string | null }>("SELECT requester_id, requester_type FROM aao.jobs WHERE tenant_id = $1 AND project_id = $2 AND job_id = $3", [tenantId, projectId, dbJobId(database.scope()!.lease!.jobId)]);
        if (job?.requester_id && (run.requester?.id !== job.requester_id || run.requester.type !== job.requester_type)) throw new DurabilityError("DURABLE_RUN_OWNER_MISMATCH");
        if ((await tx.query("INSERT INTO aao.runs (tenant_id, project_id, run_id, manifest, requester_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [tenantId, projectId, run.runId, JSON.stringify(run), run.requester?.id ?? null])).rowCount !== 1) throw new DurabilityError("DURABLE_RUN_ALREADY_EXISTS");
        await tx.query("INSERT INTO aao.checkpoints (tenant_id, project_id, run_id, sequence, checkpoint) VALUES ($1, $2, $3, 0, $4)", [tenantId, projectId, run.runId, JSON.stringify(checkpoint)]);
      });
    },
    getRun: async (runId) => manifestOf(database.read(), runId),
    async writeCheckpoint(value) {
      const checkpoint = input(DurableCheckpointSchema, value);
      await database.write(checkpoint.runId, "lease", async (tx) => {
        const previous = await latest(tx, checkpoint.runId);
        if (!previous) throw new DurabilityError("DURABLE_RUN_NOT_FOUND");
        if (checkpoint.sequence !== previous.sequence + 1 || checkpoint.planFingerprint !== previous.planFingerprint) throw new DurabilityError("DURABILITY_CONFLICT");
        await tx.query("INSERT INTO aao.checkpoints (tenant_id, project_id, run_id, sequence, checkpoint) VALUES ($1, $2, $3, $4, $5)", [tenantId, projectId, checkpoint.runId, checkpoint.sequence, JSON.stringify(checkpoint)]);
      });
    },
    getLatestCheckpoint: async (runId) => latest(database.read(), runId),

    async beginOperation(value) {
      const operation = input(DurableOperationSchema, value);
      if (operation.status !== "STARTED" || operation.recoveryReplayCount !== 0) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      await database.write(operation.runId, "lease", async (tx) => {
        await existing(tx, operation.runId);
        if ((await tx.query("INSERT INTO aao.operations (tenant_id, project_id, run_id, step, attempt, status, operation) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING", [tenantId, projectId, operation.runId, operation.step, operation.attempt, operation.status, JSON.stringify(operation)])).rowCount !== 1) throw new DurabilityError("DURABILITY_CONFLICT");
      });
    },
    markOperationReplay: (runId, operationId, expectedReplayCount) => changeOperation(runId, operationId, (operation) => {
      if (operation.status !== "STARTED" || operation.recoveryReplayCount !== expectedReplayCount || expectedReplayCount >= MAX_RECOVERY_REPLAYS) throw new DurabilityError("DURABILITY_CONFLICT");
      return { ...operation, recoveryReplayCount: expectedReplayCount + 1 };
    }),
    async recordOperationOutcome(runId, operationId, outcome, completedAt) {
      const validated = parseNodeAttemptOutcome(outcome);
      if (!validated || !isoTimestampSchema.safeParse(completedAt).success) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      await changeOperation(runId, operationId, (operation) => {
        if (operation.status !== "STARTED") throw new DurabilityError("DURABILITY_CONFLICT");
        return { ...operation, status: "OUTCOME_RECORDED", completedAt, outcome: validated };
      });
    },
    async getOperationsForRun(runId) {
      const tx = database.read();
      await existing(tx, runId);
      return (await tx.query<Parameters<typeof operationOf>[0]>(`${OPERATION} ORDER BY step, attempt`, [tenantId, projectId, runId])).rows.map((row) => operationOf(row, runId));
    },

    async requestCancellation(runId, requestedAt, attribution) {
      return database.write(id(runId), "scope", async (tx) => {
        await existing(tx, runId);
        const record = input(CancellationRecordSchema, { schemaVersion: 1, runId, requestedAt, ...(attribution?.requestedBy ? { requestedBy: { id: attribution.requestedBy.id, type: attribution.requestedBy.type } } : {}), ...(attribution?.reasonCode ? { reasonCode: attribution.reasonCode } : {}) });
        // The first accepted requester stays the accountable one.
        await tx.query("INSERT INTO aao.cancellations (tenant_id, project_id, run_id, cancellation) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [tenantId, projectId, runId, JSON.stringify(record)]);
        return (await cancellationOf(tx, runId))!;
      });
    },
    async getCancellation(runId) {
      const tx = database.read();
      await existing(tx, runId);
      return cancellationOf(tx, runId);
    },
    async listRunIds() {
      const { rows } = await database.read().query<{ run_id: string }>(`SELECT run_id FROM aao.runs WHERE tenant_id = $1 AND project_id = $2 ORDER BY run_id LIMIT ${MAX_ENUMERATION + 1}`, [tenantId, projectId]);
      if (rows.length > MAX_ENUMERATION) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
      return rows.map((row) => row.run_id).sort();
    },

    async putExternalAction(value) {
      const record = input(ExternalActionRecordSchema, value);
      await database.write(record.runId, "lease", async (tx) => {
        await existing(tx, record.runId);
        await tx.query("INSERT INTO aao.external_actions (tenant_id, project_id, run_id, tool_execution_id, invocation_state, action) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, project_id, run_id, tool_execution_id) DO UPDATE SET invocation_state = EXCLUDED.invocation_state, action = EXCLUDED.action, updated_at = clock_timestamp()", [tenantId, projectId, record.runId, record.toolExecutionId, record.providerInvocationState, JSON.stringify(record)]);
      });
    },
    async listExternalActions(runId) {
      const tx = database.read();
      await existing(tx, runId);
      const { rows } = await tx.query<{ tool_execution_id: string; action: unknown }>("SELECT tool_execution_id, action FROM aao.external_actions WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3", [tenantId, projectId, runId]);
      return rows.map((row) => {
        const record = stored(ExternalActionRecordSchema, row.action);
        if (record.runId !== runId || record.toolExecutionId !== row.tool_execution_id) throw new DurabilityError("DURABILITY_CORRUPT_STATE");
        return record;
      }).sort((left, right) => left.toolExecutionId.localeCompare(right.toolExecutionId));
    },
  };
  return Object.freeze(store);
}

/** The synchronous Approval port of `createAAO`. It works only inside a unit of work, where the Run's records are loaded. */
export function scopedApprovals(database: Database): ApprovalRepository {
  const buffer = () => {
    const scope = database.scope();
    if (!scope) throw new DurabilityError("DURABILITY_INVALID_INPUT");
    return scope.approvals;
  };
  return Object.freeze({
    get: (approvalId: string) => {
      if (!ApprovalIdSchema.safeParse(approvalId).success) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      return buffer().get(approvalId);
    },
    create: (record: ApprovalRecord) => buffer().create(record),
    compareAndSetResolution: (approvalId: string, resolved: ApprovalRecord) => buffer().compareAndSetResolution(approvalId, resolved),
    list: () => buffer().list(),
  });
}
