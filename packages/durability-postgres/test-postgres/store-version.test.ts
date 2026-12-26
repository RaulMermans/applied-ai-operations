import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import pg from "pg";
import { STORE_VERSION } from "@aao/durability";
import { assertSchema, createPool, createPostgresBackend, createPostgresTenancy, grantRuntime, loadMigrations, migrate } from "../src/index.js";
import { withDatabase } from "./own-database.js";
import { WORKFLOW, claim, codeOf, databaseUrl, enqueue, leased, sql } from "./support.js";

const setVersion = (pool: pg.Pool, version: number) => pool.query("UPDATE aao.store_meta SET store_version = $1", [version]);
const contents = async (pool: pg.Pool) => (await pool.query("SELECT (SELECT count(*) FROM aao.runs)::int AS runs, (SELECT count(*) FROM aao.jobs)::int AS jobs, (SELECT count(*) FROM aao.job_events)::int AS events, (SELECT count(*) FROM aao.audit_events)::int AS audit")).rows[0] as unknown;
const checkpoint = (pool: pg.Pool, runId: string, status: string, approvalId?: string) => pool.query("INSERT INTO aao.runs (tenant_id, project_id, run_id, manifest) VALUES ('default', 'p', $1, '{}')", [runId])
  .then(() => pool.query("INSERT INTO aao.checkpoints (tenant_id, project_id, run_id, sequence, checkpoint) VALUES ('default', 'p', $1, 0, $2)", [runId, JSON.stringify({ executionSnapshot: { run: { status }, ...(approvalId ? { wait: { referenceId: approvalId } } : {}) } })]));

describe("the store version (ADR-055)", () => {
  it("the same version starts, claims, and writes, for the local and for the hosted runtime", () => withDatabase(async ({ url, pool, role, runtimeUrl }) => {
    await migrate(pool);
    await grantRuntime(pool, role);
    const tenancy = createPostgresTenancy({ connectionString: runtimeUrl, projectId: "p" });
    const backends = [1, 2, 3].map(() => createPostgresBackend({ connectionString: url, projectId: "p", poolSize: 2 }));
    await tenancy.check();
    await Promise.all(backends.map((backend) => backend.check()));
    await enqueue(backends[0]!, "run.a");
    expect(await claim(backends[1]!)).toMatchObject({ runId: "run.a" });
    // The runtime role can read the version, but not change it.
    const runtime = createPool({ connectionString: runtimeUrl, poolSize: 1 });
    await expect(setVersion(runtime, 9)).rejects.toMatchObject({ code: "42501" });
    await Promise.all([runtime.end(), tenancy.close(), ...backends.map((backend) => backend.close())]);
  }));

  it("a newer, an older, and an unversioned database all refuse the start, and say what to do", () => withDatabase(async ({ url, pool, role, runtimeUrl }) => {
    const backend = createPostgresBackend({ connectionString: url, projectId: "p" });
    const tenancy = createPostgresTenancy({ connectionString: runtimeUrl, projectId: "p" });
    await migrate(pool, loadMigrations().slice(0, 2));
    await expect(backend.check()).rejects.toMatchObject({ code: "DURABILITY_STORE_VERSION", message: expect.stringMatching(/schema version 2, but AAO needs \d+\. Finish the waiting Runs .* run `aao-postgres migrate`/) });
    await migrate(pool);
    await expect(tenancy.check()).rejects.toThrow("Run `aao-postgres grant <role>`");
    await grantRuntime(pool, role);
    await setVersion(pool, STORE_VERSION + 1);
    for (const check of [() => backend.check(), () => tenancy.check()]) await expect(check()).rejects.toMatchObject({ code: "DURABILITY_STORE_VERSION", message: expect.stringContaining("Stop this process and start the newer AAO") });
    await pool.query("INSERT INTO aao.schema_migrations (version, name, checksum) VALUES (99, 'later', 'x')");
    await setVersion(pool, STORE_VERSION);
    await expect(assertSchema(pool)).rejects.toMatchObject({ code: "DURABILITY_STORE_VERSION", message: expect.stringContaining("newer than this AAO version") });
    await Promise.all([backend.close(), tenancy.close()]);
  }));

  it("a process that runs during the upgrade can store nothing afterwards", () => withDatabase(async ({ url, pool }) => {
    await migrate(pool);
    const states: string[] = [];
    const backend = createPostgresBackend({ connectionString: url, projectId: "p", onDatabaseError: (state) => states.push(state) });
    await enqueue(backend, "run.a");
    const job = await claim(backend);
    await enqueue(backend, "run.b");
    const before = await contents(pool);
    await setVersion(pool, STORE_VERSION + 1);
    let called = false;
    const attempts = [
      () => backend.queue.claim({ workerId: "worker.a", leaseMs: 1_000 }),
      () => backend.queue.heartbeat({ jobId: job.jobId, workerId: job.workerId!, leaseEpoch: job.leaseEpoch }, 1_000),
      () => backend.queue.release({ jobId: job.jobId, workerId: job.workerId!, leaseEpoch: job.leaseEpoch }),
      () => backend.transact({ runId: "run.c" }, (transaction) => transaction.enqueue({ runId: "run.c", ...WORKFLOW, payload: { kind: "start", values: {} } })),
      () => backend.runLeased(job, async () => { called = true; return { state: "done" }; }),
    ];
    for (const attempt of attempts) expect(await codeOf(attempt())).toBe("DURABILITY_STORE_VERSION");
    expect(states).toContain("AAOSV");
    expect(called).toBe(true);
    expect(await contents(pool)).toEqual(before);
    await backend.close();
  }));

  it("the writes of Sprint 46, which name no version, fail after migration 3", () => withDatabase(async ({ url, pool }) => {
    await migrate(pool, loadMigrations().slice(0, 2));
    // That version used the same statements on a plain connection.
    const old = new pg.Pool({ connectionString: url, max: 1 });
    const start = "INSERT INTO aao.jobs (tenant_id, project_id, run_id, workflow_id, workflow_version, kind, payload, requester_id, requester_type) VALUES ('default', 'p', $1, 'w', '1.0.0', 'start', '{}', NULL, NULL)";
    await old.query(start, ["run.old"]);
    await old.query("UPDATE aao.jobs SET state = 'done'");
    await migrate(pool);
    await expect(old.query(start, ["run.late"])).rejects.toMatchObject({ code: "AAOSV" });
    await expect(old.query("UPDATE aao.jobs SET state = 'queued'")).rejects.toMatchObject({ code: "AAOSV" });
    expect((await pool.query("SELECT run_id, state FROM aao.jobs")).rows).toEqual([{ run_id: "run.old", state: "done" }]);
    await old.end();
  }));

  it("every table that a runtime can write has the trigger", async () => {
    const { rows } = await sql.query("SELECT tablename FROM pg_tables WHERE schemaname = 'aao' AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = ('aao.' || tablename)::regclass AND tgname = 'store_version' AND tgenabled = 'O') ORDER BY 1");
    expect(rows).toEqual([{ tablename: "schema_migrations" }, { tablename: "store_meta" }]);
  });
});

describe("the upgrade needs a store that nobody is working on", () => {
  it("refuses open jobs always, and unfinished Runs unless the operator accepts them", () => withDatabase(async ({ pool, role }) => {
    // The owner is no superuser here: row-level security must not hide the work from the check.
    await pool.query(`ALTER DATABASE ${role} OWNER TO ${role}`);
    const url = new URL(databaseUrl);
    [url.pathname, url.username, url.password] = [`/${role}`, role, "test-only"];
    const owner = createPool({ connectionString: url.href, poolSize: 1 });
    try {
      await migrate(owner, loadMigrations().slice(0, 2));
      await pool.query("INSERT INTO aao.jobs (tenant_id, project_id, run_id, workflow_id, workflow_version, kind, payload) VALUES ('default', 'p', 'run.open', 'w', '1', 'start', '{}')");
      await checkpoint(pool, "run.waits", "WAITING_FOR_APPROVAL");
      await checkpoint(pool, "run.over", "COMPLETED");
      await expect(migrate(owner, undefined, { allowWaiting: true })).rejects.toThrow("1 jobs are queued or running (run.open)");
      await pool.query("UPDATE aao.jobs SET state = 'done'");
      await expect(migrate(owner)).rejects.toThrow("1 Runs are not finished (run.waits)");
      expect((await pool.query("SELECT max(version)::int AS version, to_regclass('aao.store_meta') AS meta FROM aao.schema_migrations")).rows).toEqual([{ version: 2, meta: null }]);
      // A second Run waits too, but a reviewer rejected it. It does not count.
      await checkpoint(pool, "run.rejected", "WAITING_FOR_APPROVAL", "approval.no");
      await pool.query("INSERT INTO aao.approvals (tenant_id, project_id, approval_id, run_id, status, approval) SELECT tenant_id, project_id, 'approval.no', run_id, 'rejected', '{}' FROM aao.runs WHERE run_id = 'run.rejected'");
      await expect(migrate(owner)).rejects.toThrow("1 Runs are not finished (run.waits)");
      expect(await migrate(owner, undefined, { allowWaiting: true })).toEqual({ applied: [3], version: 3 });
      expect((await pool.query("SELECT count(*)::int AS open FROM pg_class WHERE relnamespace = 'aao'::regnamespace AND relrowsecurity AND NOT relforcerowsecurity")).rows).toEqual([{ open: 0 }]);
    } finally { await owner.end(); }
  }));

  it("waits for a write that is on its way", () => withDatabase(async ({ pool }) => {
    await migrate(pool, loadMigrations().slice(0, 2));
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO aao.jobs (tenant_id, project_id, run_id, workflow_id, workflow_version, kind, payload) VALUES ('default', 'p', 'run.late', 'w', '1', 'start', '{}')");
    const upgrade = migrate(pool).then(() => "migrated", (error: Error) => error.message);
    await expect.poll(async () => (await sql.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'LOCK TABLE%'")).rowCount).toBeGreaterThan(0);
    await client.query("COMMIT");
    client.release();
    expect(await upgrade).toContain("run.late");
  }));
});

it("a leased Run still works with the guard in place", async () => {
  const backend = createPostgresBackend({ connectionString: databaseUrl, projectId: `project.${randomBytes(4).toString("hex")}`, poolSize: 3 });
  expect(await leased(backend, "run.a", async () => "stored")).toBe("stored");
  await backend.close();
});
