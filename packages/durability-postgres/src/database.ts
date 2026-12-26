import { AsyncLocalStorage } from "node:async_hooks";
import pg, { type Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { DurabilityError, STORE_VERSION, durabilityCodeOf, type DurabilityFailureCode, type JobLease } from "@aao/durability";
import type { AuditRecorder, TraceRecorder } from "@aao/observability";
import type { ApprovalBuffer } from "./approvals.js";

export interface Tx { query<R extends QueryResultRow>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>> }

/**
 * One unit of work for one Run. A `decision` is a single transaction. A
 * `leased` scope is a claimed job: it opens one short transaction per write,
 * and each of them checks the lease again.
 */
export interface Scope {
  readonly runId: string;
  readonly lease?: JobLease;
  readonly approvals: ApprovalBuffer;
  readonly audit: AuditRecorder;
  readonly trace: TraceRecorder;
  /** Evidence that was emitted but is not stored yet. Each transaction has its own set, so it never waits for a write that waits for it. */
  readonly pending: Set<Promise<void>>;
  /** Whether the current transaction stored an Approval or evidence, which a rollback would undo. */
  readonly touched: { value: boolean };
  /** Set by the first failed write. Nothing more is stored through this scope afterwards. */
  readonly state: { failed?: DurabilityFailureCode };
  readonly tx?: Tx;
}

export interface PoolOptions { connectionString: string; poolSize?: number; onDatabaseError?: (sqlState: string) => void }

/**
 * The timeouts keep a stalled process from blocking the others. If it stops
 * inside a transaction, Postgres ends that transaction and frees its locks.
 */
export function createPool(options: PoolOptions): Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.poolSize ?? 10,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    // An idle pool must not keep a finished command alive.
    allowExitOnIdle: true,
    statement_timeout: 15_000,
    lock_timeout: 10_000,
    idle_in_transaction_session_timeout: 10_000,
    application_name: "aao",
    onConnect: async (client) => {
      // The pool listens only while a connection is idle. One that breaks between two statements of a transaction would end
      // the process. The next statement fails anyway, and the pool replaces the connection.
      client.on("error", () => undefined);
      // The database compares this with its own version before every write (ADR-055).
      await client.query("SELECT set_config('aao.store_version', $1, false)", [String(STORE_VERSION)]);
    },
  });
  // An idle connection that the server closed is replaced on next use. Without a listener it would end the process.
  pool.on("error", (error) => options.onDatabaseError?.(sqlStateOf(error)));
  return pool;
}

export const sqlStateOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "UNKNOWN";
};

/** What the trigger of migration 3 raises when this process has another store version than the database. */
export const WRONG_STORE_VERSION = "AAOSV";
/** No driver text leaves this package: a database failure becomes a redacted `DurabilityError`. */
export function databaseFailure(error: unknown, onDatabaseError: (sqlState: string) => void): DurabilityError {
  const state = sqlStateOf(error);
  onDatabaseError(state);
  return new DurabilityError(state === WRONG_STORE_VERSION ? "DURABILITY_STORE_VERSION" : "DURABILITY_IO_FAILED");
}

const ACTIVE_LEASE = "tenant_id = $1 AND job_id = $2 AND worker_id = $3 AND lease_epoch = $4 AND state = 'leased' AND lease_expires_at > clock_timestamp()";
export const leaseValues = (tenantId: string, lease: JobLease): unknown[] => [tenantId, dbJobId(lease.jobId), lease.workerId, lease.leaseEpoch];
export { ACTIVE_LEASE };

export const jobIdOf = (id: string): string => `job.${id}`;
export function dbJobId(jobId: string): string {
  const match = /^job\.([1-9][0-9]{0,18})$/.exec(jobId);
  if (!match) throw new DurabilityError("DURABILITY_INVALID_INPUT");
  return match[1]!;
}

/** Transactions, Run locks, and fencing. Everything that writes goes through here. */
export function createDatabase(pool: Pool, tenantId: string, projectId: string, onDatabaseError: (sqlState: string) => void = () => undefined) {
  const scopes = new AsyncLocalStorage<Scope>();

  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (error) {
      if (error instanceof DurabilityError) throw error;
      throw databaseFailure(error, onDatabaseError);
    }
  }
  /** One connection runs one statement at a time, so concurrent callers queue here. */
  function serial(client: PoolClient): Tx & { close(): void } {
    let tail: Promise<unknown> = Promise.resolve();
    let open = true;
    return {
      query<R extends QueryResultRow>(text: string, values?: readonly unknown[]) {
        const next = tail.then(() => guarded(() => {
          if (!open) throw new DurabilityError("DURABILITY_CONFLICT");
          return client.query<R>(text, values as unknown[]);
        }));
        tail = next.catch(() => undefined);
        return next;
      },
      close() { open = false; },
    };
  }
  // A read outside a unit of work is a transaction too, because the tenant is set per transaction.
  const reader: Tx = { query: <R extends QueryResultRow>(text: string, values?: readonly unknown[]) => transaction((tx) => tx.query<R>(text, values)) };

  /** The one place where a connection gets a tenant. The setting ends with the transaction, so a pooled connection never keeps it. */
  async function transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await guarded(() => pool.connect());
    const tx = serial(client);
    let broken = true;
    try {
      await tx.query("BEGIN");
      await tx.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
      const result = await work(tx);
      // Postgres answers COMMIT with ROLLBACK when a statement failed earlier.
      if ((await tx.query("COMMIT")).command !== "COMMIT") throw new DurabilityError("DURABILITY_IO_FAILED");
      broken = false;
      return result;
    } catch (error) {
      try { await tx.query("ROLLBACK"); broken = false; } catch { /* the connection is discarded below */ }
      throw error;
    } finally {
      tx.close();
      client.release(broken);
    }
  }

  /** Waits until all emitted evidence is stored. A missing Audit event fails the unit of work. */
  async function settleEvidence(scope: Scope): Promise<void> {
    while (scope.pending.size > 0) await Promise.all(scope.pending);
    if (scope.state.failed) throw new DurabilityError(scope.state.failed);
    if (scope.audit.health().issueCount > 0) throw new DurabilityError("DURABILITY_IO_FAILED");
  }

  /**
   * One fenced transaction. All writes of a Run take the same advisory lock
   * first and the job row second, so two writers can never wait for each other.
   */
  async function open<T>(scope: Scope, work: (tx: Tx) => Promise<T>, evidence: boolean): Promise<T> {
    const touched = { value: false };
    try {
      return await transaction(async (tx) => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(["aao.run", tenantId, projectId, scope.runId])]);
        if (scope.lease && (await tx.query(`SELECT 1 FROM aao.jobs WHERE ${ACTIVE_LEASE} FOR UPDATE`, leaseValues(tenantId, scope.lease))).rowCount !== 1) throw new DurabilityError("DURABILITY_LEASE_LOST");
        const inner: Scope = { ...scope, tx, pending: new Set(), touched };
        return scopes.run(inner, async () => {
          await scope.approvals.load(tx);
          touched.value = await scope.approvals.flush(tx) || touched.value;
          const result = await work(tx);
          touched.value = await scope.approvals.flush(tx) || touched.value;
          if (evidence) await settleEvidence(inner);
          return result;
        });
      });
    } catch (error) {
      // The rollback also undid Approvals and evidence that memory still counts as stored, so this scope is over.
      // A refused write, such as a conflict, is the exception: it is the caller's answer, and nothing was undone.
      const code = durabilityCodeOf(error);
      if (touched.value || (error instanceof DurabilityError && (code === "DURABILITY_LEASE_LOST" || code === "DURABILITY_IO_FAILED" || code === "DURABILITY_STORE_VERSION"))) scope.state.failed ??= code;
      throw error;
    }
  }

  /**
   * A write to the current Run. `lease` marks execution writes: checkpoints,
   * operations, and external commitments. A decision may not make them.
   */
  async function write<T>(runId: string, needs: "lease" | "scope" | "evidence", work: (tx: Tx) => Promise<T>): Promise<T> {
    const scope = scopes.getStore();
    if (!scope || scope.runId !== runId) throw new DurabilityError("DURABILITY_INVALID_INPUT");
    if (needs === "lease" && !scope.lease) throw new DurabilityError("DURABILITY_LEASE_LOST");
    if (scope.state.failed) throw new DurabilityError(scope.state.failed);
    if (scope.tx) return work(scope.tx);
    // Before anything else is stored, for example "the provider is being called", its evidence so far must be.
    if (needs !== "evidence") await settleEvidence(scope);
    return open(scope, work, needs !== "evidence");
  }

  return {
    tenantId,
    projectId,
    scope: () => scopes.getStore(),
    run: <T>(scope: Scope, work: () => Promise<T>): Promise<T> => scopes.run(scope, work),
    /** Reads see the current transaction, if there is one. */
    read: (): Tx => scopes.getStore()?.tx ?? reader,
    transaction,
    open,
    write,
    settleEvidence,
  };
}
export type Database = ReturnType<typeof createDatabase>;
