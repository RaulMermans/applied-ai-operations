import { z } from "zod";
import { ApprovalIdSchema, AuditCodeSchema, JsonObjectSchema, type AuditEvent, type AuditPort, type Principal, type TraceEvent } from "@aao/contracts";
import type { RuntimeTracePort } from "@aao/runtime";
import type { DurabilityStore } from "./store.js";

/**
 * The contract of a shared durable backend: one database that holds Run
 * state, Approvals, Audit, Trace, and a leased job queue (ADR-051). It is
 * storage-neutral. AAO decides what a job means; the backend only makes
 * claims exclusive, fences stale workers, and commits related writes together.
 */

/** What a worker is asked to do. It names intent only: the stored Run decides what actually happens. */
export const DurableJobPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), values: JsonObjectSchema }).strict(),
  z.object({ kind: z.literal("resume"), trigger: z.enum(["manual", "approval"]), approvalId: ApprovalIdSchema.optional() }).strict(),
  /** `fromSequence` is the failed checkpoint a person asked to retry. Once the Run moved past it, the request was used. */
  z.object({ kind: z.literal("retry"), fromSequence: z.number().int().nonnegative() }).strict(),
]);
export type DurableJobPayload = z.infer<typeof DurableJobPayloadSchema>;

/** `parked` means that no worker continues the Run by itself and a person must look at it. */
export type DurableJobState = "queued" | "leased" | "done" | "parked";

export interface DurableJobRequest {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  payload: DurableJobPayload;
  /**
   * Who asked for the Run. Required for the first job of a Run. For later
   * jobs the backend takes it from the stored Run, whoever queued them.
   */
  requester?: Principal;
}

export interface DurableJob extends DurableJobRequest {
  jobId: string;
  state: DurableJobState;
  /** How many times a worker claimed this job. */
  attempt: number;
  /** How many times it was put back after a transient failure. */
  retryCount: number;
  /** Rises with every claim. A write that carries an older value is refused. */
  leaseEpoch: number;
  workerId?: string;
  leaseExpiresAt?: string;
  /** The worker whose expired lease the current or last claim took over. */
  reclaimedFromWorkerId?: string;
  availableAt: string;
  lastErrorCode?: string;
  createdAt: string;
  updatedAt: string;
}

/** The fencing token. Every Run write of a worker must present the active one. */
export interface JobLease {
  jobId: string;
  workerId: string;
  leaseEpoch: number;
}

export type JobSettlement =
  | { state: "done" }
  | { state: "parked"; code: string }
  /** Try again after `delayMs`, because of a transient failure. */
  | { state: "retry"; code: string; delayMs: number }
  /** Give the job back at once, for example at shutdown. */
  | { state: "release" };

export interface JobQueue {
  /**
   * Claims the next runnable job, or takes over one whose lease expired.
   * At most one job per Run is leased, and a Run's jobs run in order.
   */
  claim(worker: { workerId: string; leaseMs: number }): Promise<DurableJob | undefined>;
  /** Extends a lease that is still active. `false` means it was lost. */
  heartbeat(lease: JobLease, leaseMs: number): Promise<boolean>;
  /** Ends a lease without running more work. `false` means it was already lost. */
  release(lease: JobLease): Promise<boolean>;
  /** The latest job of each named Run, or of every Run. */
  latest(runIds?: readonly string[]): Promise<ReadonlyMap<string, DurableJob>>;
}

/** Writes that belong to the decision being made. They commit with it or not at all. */
export interface DurableTransaction {
  enqueue(job: DurableJobRequest): Promise<DurableJob>;
  /** The Run's queued or leased jobs, oldest first. */
  activeJobs(): Promise<readonly DurableJob[]>;
  /**
   * Remembers which Run a caller's own request key started (ADR-052). If the
   * same requester used the key before, returns that Run. Rejects
   * `DURABILITY_CONFLICT` if the request itself was different.
   */
  startOnce(request: { requesterId: string; keyHash: string; digest: string }): Promise<{ runId: string; first: boolean }>;
  /** Marks a remote link as used. `false` means it already was. */
  consumeRemoteToken(tokenId: string, expiresAt: number): Promise<boolean>;
}

export interface RemoteDeliveryRecord {
  schemaVersion: 1;
  approvalId: string;
  reviewerId: string;
  format: "webhook" | "slack";
  status: "sent" | "failed";
  attemptedAt: string;
  expiresAt: string;
}

export interface RemoteApprovalLedger {
  isTokenUsed(tokenId: string): Promise<boolean>;
  recordDelivery(delivery: RemoteDeliveryRecord): Promise<void>;
  /** The last delivery to each reviewer, newest first. */
  readDeliveries(approvalId: string): Promise<readonly RemoteDeliveryRecord[]>;
}

/** The Approvals that a snapshot loads. */
export type ApprovalScope = { readonly runId: string } | { readonly approvalId: string } | { readonly status: "pending" };

export interface DurableBackend {
  readonly kind: string;
  /** Every read and write of this backend is confined to this tenant (ADR-052). */
  readonly tenantId: string;
  /** For `createAAO({ durability: { store } })`. It accepts Run writes only inside `runLeased`. */
  readonly store: DurabilityStore;
  /** For `createAAO({ trace, audit })`. Inside `transact` and `runLeased`, Audit events join the current transaction. */
  readonly trace: RuntimeTracePort;
  readonly audit: AuditPort;
  readonly queue: JobQueue;
  readonly remote: RemoteApprovalLedger;
  /** Rejects if the database is unreachable or its schema is not the expected version. */
  check(): Promise<void>;
  /**
   * A read-only view whose synchronous Approval reads come from one loaded snapshot. Without a scope it loads every
   * Approval, which has a limit. Whatever decides, continues, or sends must name what it needs.
   */
  snapshot(scope?: ApprovalScope): Promise<DurabilityStore>;
  readTrace(runId: string): Promise<TraceEvent[]>;
  readAudit(runIds: readonly string[]): Promise<{ events: AuditEvent[]; valid: boolean }>;
  /**
   * Runs one decision about one Run in one transaction. Approval changes,
   * Audit events, and jobs commit together. If an Audit event cannot be
   * stored, nothing commits. It never grants checkpoint or external writes.
   */
  transact<T>(target: { runId: string } | { approvalId: string }, work: (transaction: DurableTransaction) => Promise<T>): Promise<T>;
  /**
   * Runs a claimed job. Each write inside checks the lease in its own
   * transaction. The settlement commits last, together with its evidence.
   * Rejects `DURABILITY_LEASE_LOST` if another worker took over.
   */
  runLeased(job: DurableJob, work: () => Promise<JobSettlement>): Promise<JobSettlement>;
  close(): Promise<void>;
}

/** Bounded exponential backoff. `spread` (0 to 1) moves up to a fifth of the delay, so workers do not retry in step. */
export function retryDelayMs(retryCount: number, options: { baseMs: number; maxMs: number; spread?: number }): number {
  const delay = Math.min(options.maxMs, options.baseMs * 2 ** Math.min(Math.max(retryCount, 0), 30));
  return Math.round(delay * (1 - 0.2 * Math.min(Math.max(options.spread ?? 0, 0), 1)));
}

/** Bounds a code for storage: an unexpected value becomes a fixed one, never free text. */
export function jobCode(code: string | undefined): string {
  return AuditCodeSchema.safeParse(code).success ? code! : "UNCLASSIFIED_FAILURE";
}
