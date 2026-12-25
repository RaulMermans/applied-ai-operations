import { AUDIT_GENESIS_HASH, type AuditEvent, type TraceEvent } from "@aao/contracts";
import { AuditStoreError, TraceStoreError, checkAuditEvent, checkTraceEvent, serializeAuditEvent, serializeTraceEvent, validateAuditStream, type AuditStore, type TraceStore } from "@aao/observability";
import type { Database, Tx } from "./database.js";

/** A conflict is an answer, not a database failure, so it must not roll back what else the transaction stored. */
function settled(outcome: "appended" | "duplicate" | Error): "appended" | "duplicate" {
  if (outcome instanceof Error) throw outcome;
  return outcome;
}

/**
 * Audit and Trace in Postgres, with the append rules of the file stores. The
 * Run lock serializes appends, and a stale recorder gets a sequence conflict
 * without a failed statement, so it can reread and append again in the same
 * transaction.
 */
export function createPostgresAuditStore(database: Database): AuditStore {
  const { tenantId, projectId } = database;
  const load = async (tx: Tx, streamId: string) => (await tx.query<{ event: unknown }>("SELECT event FROM aao.audit_events WHERE tenant_id = $1 AND project_id = $2 AND stream_id = $3 ORDER BY sequence", [tenantId, projectId, streamId])).rows.map((row) => row.event);
  const verified = async (streamId: string): Promise<AuditEvent[]> => {
    const events = await load(database.read(), streamId);
    if (!validateAuditStream(events, { streamId, integrityOnly: true }).valid) throw new AuditStoreError("AUDIT_STORE_CORRUPT");
    return events as AuditEvent[];
  };
  return Object.freeze({
    async append(value: AuditEvent) {
      const checked = checkAuditEvent(value);
      if (!checked.ok) throw new AuditStoreError(checked.code);
      const event = checked.event;
      return settled(await database.write(event.runId, "evidence", async (tx) => {
        const { rows: [same] } = await tx.query<{ event: AuditEvent }>("SELECT event FROM aao.audit_events WHERE tenant_id = $1 AND project_id = $2 AND stream_id = $3 AND event_id = $4", [tenantId, projectId, event.streamId, event.eventId]);
        if (same) {
          if (serializeAuditEvent(same.event) === serializeAuditEvent(event)) return "duplicate" as const;
          return new AuditStoreError("AUDIT_EVENT_CONFLICT");
        }
        const { rows: [last] } = await tx.query<{ event: AuditEvent }>("SELECT event FROM aao.audit_events WHERE tenant_id = $1 AND project_id = $2 AND stream_id = $3 ORDER BY sequence DESC LIMIT 1", [tenantId, projectId, event.streamId]);
        if (event.sequence !== (last ? last.event.sequence + 1 : 0) || event.previousHash !== (last?.event.eventHash ?? AUDIT_GENESIS_HASH)) return new AuditStoreError("AUDIT_SEQUENCE_CONFLICT");
        await tx.query("INSERT INTO aao.audit_events (tenant_id, project_id, stream_id, sequence, event_id, event) VALUES ($1, $2, $3, $4, $5, $6)", [tenantId, projectId, event.streamId, event.sequence, event.eventId, JSON.stringify(event)]);
        return "appended" as const;
      }));
    },
    getStream: verified,
    getEvent: async (streamId: string, eventId: string) => (await verified(streamId)).find((event) => event.eventId === eventId),
    verifyStream: async (streamId: string) => validateAuditStream(await load(database.read(), streamId), { streamId }),
  });
}

export function createPostgresTraceStore(database: Database): TraceStore {
  const { tenantId, projectId } = database;
  const read = async (runId: string): Promise<TraceEvent[]> => (await database.read().query<{ event: unknown }>("SELECT event FROM aao.trace_events WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 ORDER BY sequence", [tenantId, projectId, runId])).rows.map((row, index) => {
    const checked = checkTraceEvent(row.event);
    if (!checked.ok || checked.event.runId !== runId || checked.event.sequence !== index) throw new TraceStoreError("TRACE_STORE_CORRUPT");
    return checked.event;
  });
  return Object.freeze({
    async append(value: TraceEvent) {
      const checked = checkTraceEvent(value);
      if (!checked.ok) throw new TraceStoreError(checked.code);
      const event = checked.event;
      return settled(await database.write(event.runId, "evidence", async (tx) => {
        const { rows: [same] } = await tx.query<{ event: TraceEvent }>("SELECT event FROM aao.trace_events WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 AND event_id = $4", [tenantId, projectId, event.runId, event.eventId]);
        if (same) {
          if (serializeTraceEvent(same.event) === serializeTraceEvent(event)) return "duplicate" as const;
          return new TraceStoreError("TRACE_EVENT_CONFLICT");
        }
        const { rows: [last] } = await tx.query<{ event: TraceEvent }>("SELECT event FROM aao.trace_events WHERE tenant_id = $1 AND project_id = $2 AND run_id = $3 ORDER BY sequence DESC LIMIT 1", [tenantId, projectId, event.runId]);
        if (last && (last.event.traceId !== event.traceId || last.event.workflowId !== event.workflowId || last.event.workflowVersion !== event.workflowVersion)) return new TraceStoreError("TRACE_EVENT_CONFLICT");
        if (event.sequence !== (last ? last.event.sequence + 1 : 0)) return new TraceStoreError("TRACE_SEQUENCE_CONFLICT");
        await tx.query("INSERT INTO aao.trace_events (tenant_id, project_id, run_id, sequence, event_id, event) VALUES ($1, $2, $3, $4, $5, $6)", [tenantId, projectId, event.runId, event.sequence, event.eventId, JSON.stringify(event)]);
        return "appended" as const;
      }));
    },
    getRunTrace: read,
    getEvent: async (runId: string, eventId: string) => (await read(runId)).find((event) => event.eventId === eventId),
    getLastSequence: async (runId: string) => (await read(runId)).length - 1,
  });
}
