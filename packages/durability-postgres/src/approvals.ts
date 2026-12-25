import type { ApprovalRepository } from "@aao/approval";
import { ApprovalRecordSchema, isJsonSafe, type ApprovalRecord } from "@aao/contracts";
import { DurabilityError } from "@aao/durability";
import type { Tx } from "./database.js";

/**
 * The Approval Engine is synchronous and stays that way. This buffer gives
 * it the Run's Approvals, loaded before it runs, and remembers what it
 * changed. `flush` stores the changes inside the transaction of the write
 * that depends on them, with the same create-if-absent and
 * pending-to-terminal rules as the file store, enforced again in SQL.
 */
export class ApprovalBuffer implements ApprovalRepository {
  private readonly records = new Map<string, { record: ApprovalRecord; change?: "create" | "resolve" }>();

  private loaded = false;

  constructor(private readonly tenantId: string, private readonly projectId: string, private readonly loadRecords: (tx: Tx) => Promise<readonly ApprovalRecord[]>) {}

  /** Loads the records once, in the first transaction of the unit of work and under its lock. */
  async load(tx: Tx): Promise<void> {
    if (this.loaded) return;
    for (const record of await this.loadRecords(tx)) this.records.set(record.approvalId, { record: freeze(record) });
    this.loaded = true;
  }

  get(approvalId: string): ApprovalRecord | undefined {
    return this.records.get(approvalId)?.record;
  }
  list(): readonly ApprovalRecord[] {
    return [...this.records.values()].map((entry) => entry.record).sort((left, right) => left.approvalId.localeCompare(right.approvalId));
  }
  create(input: ApprovalRecord): ApprovalRecord {
    const existing = this.records.get(input.approvalId);
    if (existing) return existing.record;
    const record = freeze(validRecord(input, "DURABILITY_INVALID_INPUT"));
    this.records.set(record.approvalId, { record, change: "create" });
    return record;
  }
  compareAndSetResolution(approvalId: string, resolved: ApprovalRecord): boolean {
    const current = this.records.get(approvalId);
    if (!current || current.record.status !== "pending" || resolved.approvalId !== approvalId || resolved.status === "pending") return false;
    if (current.record.runId !== resolved.runId || current.record.nodeId !== resolved.nodeId || current.record.requestFingerprint !== resolved.requestFingerprint) throw new DurabilityError("DURABILITY_CONFLICT");
    this.records.set(approvalId, { record: freeze(validRecord(resolved, "DURABILITY_INVALID_INPUT")), change: current.change ?? "resolve" });
    return true;
  }

  /** Returns whether anything was stored. A rollback after that leaves this buffer wrong, so its scope must end. */
  async flush(tx: Tx): Promise<boolean> {
    let stored = false;
    for (const entry of this.records.values()) {
      const { record, change } = entry;
      if (!change) continue;
      const result = change === "create"
        ? await tx.query("INSERT INTO aao.approvals (tenant_id, project_id, approval_id, run_id, status, approval, requester_id) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING", [this.tenantId, this.projectId, record.approvalId, record.runId, record.status, JSON.stringify(record), record.requestedBy.id])
        : await tx.query("UPDATE aao.approvals SET status = $4, approval = $5, updated_at = clock_timestamp() WHERE tenant_id = $1 AND project_id = $2 AND approval_id = $3 AND status = 'pending'", [this.tenantId, this.projectId, record.approvalId, record.status, JSON.stringify(record)]);
      if (result.rowCount !== 1) throw new DurabilityError("DURABILITY_CONFLICT");
      stored = true;
      delete entry.change;
    }
    return stored;
  }
}

export function validRecord(value: unknown, code: "DURABILITY_INVALID_INPUT" | "DURABILITY_CORRUPT_STATE"): ApprovalRecord {
  const parsed = isJsonSafe(value) ? ApprovalRecordSchema.safeParse(value) : undefined;
  if (!parsed?.success) throw new DurabilityError(code);
  return parsed.data;
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}
