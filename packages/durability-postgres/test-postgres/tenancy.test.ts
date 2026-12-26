import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, inject, it } from "vitest";
import type { Principal } from "@aao/contracts";
import type { TenancyBackend, TenantScope } from "@aao/durability";
import { clockAt, createEffects, initial, world } from "../../durability/test/fixtures.js";
import { createPool, createPostgresTenancy, loadMigrations, migrate } from "../src/index.js";
import { DONE, WORKFLOW, codeOf, databaseUrl, newProject, sql } from "./support.js";

const runtimeUrl = inject("runtimeDatabaseUrl");
const alice: Principal = { id: "user.alice", type: "user" };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const open = new Set<TenancyBackend>();
/** One connection makes every tenant take turns on it. */
const tenancy = (projectId = newProject(), url = runtimeUrl, poolSize = 1) => {
  const backend = createPostgresTenancy({ connectionString: url, projectId, poolSize });
  open.add(backend);
  return backend;
};
afterEach(async () => { await Promise.all([...open].map((item) => item.close())); open.clear(); });

const queue = ({ backend }: TenantScope, runId: string, requester: Principal | undefined = alice) =>
  backend.transact({ runId }, (transaction) => transaction.enqueue({ runId, ...WORKFLOW, payload: { kind: "start", values: {} }, ...(requester ? { requester } : {}) }));
const execute = async (scope: TenantScope, runId: string) => {
  const { backend } = scope;
  await queue(scope, runId);
  const job = (await backend.queue.claim({ workerId: "worker.a", leaseMs: 30_000 }))!;
  await backend.runLeased(job, async () => {
    const w = world({ root: "unused", effects: createEffects(), clock: clockAt(0), store: backend.store });
    const manifest = await w.host.execute({ runId, initialState: initial(runId) });
    if (!manifest.ok) throw new Error(JSON.stringify(manifest.failure));
    return DONE;
  });
  return (await backend.snapshot()).approvals.list!().find((item) => item.runId === runId)!.approvalId;
};
/** The shared fixture host attests nobody, so jobs of these tests are changed to match it. */
const anonymous = (projectId: string) => sql.query("UPDATE aao.jobs SET requester_id = NULL, requester_type = NULL WHERE project_id = $1", [projectId]);

describe("tenants on one pooled connection", () => {
  it("shows and changes nothing of another tenant, even with its identifiers", async () => {
    const projectId = newProject();
    const shared = tenancy(projectId);
    await shared.check();
    const [a, b] = [shared.forTenant("tenant-a"), shared.forTenant("tenant-b")];
    await queue(a, "run.same");
    await queue(b, "run.same");
    await anonymous(projectId);
    const start = async ({ backend }: TenantScope) => {
      const job = (await backend.queue.claim({ workerId: "worker.a", leaseMs: 30_000 }))!;
      await backend.runLeased(job, async () => {
        const w = world({ root: "unused", effects: createEffects(), clock: clockAt(0), store: backend.store });
        await w.host.execute({ runId: "run.same", initialState: initial("run.same") });
        return DONE;
      });
    };
    await start(a);
    // B has the same Run ID and still has no Run: only its own job is there.
    expect(await b.backend.store.getRun("run.same")).toBeUndefined();
    expect(await b.backend.store.listRunIds()).toEqual([]);
    const approvalId = (await a.backend.snapshot()).approvals.list!()[0]!.approvalId;
    expect((await b.backend.snapshot()).approvals.get(approvalId)).toBeUndefined();
    expect(await codeOf(b.backend.transact({ approvalId }, async () => undefined))).toBe("DURABLE_RUN_NOT_FOUND");
    expect(await b.backend.readTrace("run.same")).toEqual([]);
    expect((await b.backend.queue.latest()).get("run.same")!.state).toBe("queued");
    await start(b);
    expect((await a.backend.store.getLatestCheckpoint("run.same"))!.sequence).toBe(2);
    expect((await b.backend.store.getLatestCheckpoint("run.same"))!.sequence).toBe(2);
  });

  it("claims, extends, and ends only its own jobs", async () => {
    const shared = tenancy();
    const [a, b] = [shared.forTenant("tenant-a"), shared.forTenant("tenant-b")];
    await queue(a, "run.a");
    expect(await b.backend.queue.claim({ workerId: "worker.a", leaseMs: 30_000 })).toBeUndefined();
    const job = (await a.backend.queue.claim({ workerId: "worker.a", leaseMs: 30_000 }))!;
    expect(job.requester).toEqual(alice);
    const lease = { jobId: job.jobId, workerId: "worker.a", leaseEpoch: job.leaseEpoch };
    expect(await b.backend.queue.heartbeat(lease, 30_000)).toBe(false);
    expect(await b.backend.queue.release(lease)).toBe(false);
    // A job that is run under the wrong tenant holds no lease there, so it can write nothing.
    let ran = false;
    expect(await codeOf(b.backend.runLeased(job, async () => { ran = true; return DONE; }))).toBe("DURABILITY_LEASE_LOST");
    expect(ran).toBe(false);
    expect(await a.backend.queue.heartbeat(lease, 30_000)).toBe(true);
  });

  it("keeps tenants apart while 200 reads and writes share four connections", async () => {
    const shared = tenancy(newProject(), runtimeUrl, 4);
    const scopes = Array.from({ length: 8 }, (_, index) => shared.forTenant(`tenant-${index}`));
    await Promise.all(Array.from({ length: 200 }, async (_, index) => {
      const scope = scopes[index % 8]!;
      await queue(scope, `run.${scope.tenantId}.${index}`);
      const seen = [...(await scope.backend.queue.latest()).keys()];
      expect(seen.every((runId) => runId.startsWith(`run.${scope.tenantId}.`))).toBe(true);
    }));
    for (const scope of scopes) expect((await scope.backend.queue.latest()).size).toBe(25);
  });
});

describe("row-level security", () => {
  it("hides every row without a tenant, refuses writes for another one, and leaves nothing on the connection", async () => {
    const projectId = newProject();
    await queue(tenancy(projectId).forTenant("tenant-a"), "run.a");
    const pool = createPool({ connectionString: runtimeUrl, poolSize: 1 });
    const count = async () => Number((await pool.query("SELECT count(*) AS n FROM aao.jobs")).rows[0].n);
    const insert = (tenantId: string) => pool.query("INSERT INTO aao.audit_events (tenant_id, project_id, stream_id, sequence, event_id, event) VALUES ($1, $2, 's', 0, 'e', '{}')", [tenantId, projectId]);
    try {
      expect(await count()).toBe(0);
      await pool.query("BEGIN");
      await pool.query("SELECT set_config('app.current_tenant', 'tenant-a', true)");
      // No tenant or project predicate here: the policy alone filters.
      expect((await pool.query("SELECT DISTINCT tenant_id FROM aao.jobs")).rows).toEqual([{ tenant_id: "tenant-a" }]);
      await expect(insert("tenant-b")).rejects.toMatchObject({ code: "42501" });
      await pool.query("ROLLBACK");
      expect(await count()).toBe(0);
      await expect(insert("tenant-a")).rejects.toMatchObject({ code: "42501" });
      await expect(pool.query("ALTER TABLE aao.jobs DISABLE ROW LEVEL SECURITY")).rejects.toMatchObject({ code: "42501" });
      await expect(pool.query("DELETE FROM aao.runs")).rejects.toMatchObject({ code: "42501" });
    } finally { await pool.end(); }
  });

  it("covers every table with a tenant, and hosted mode refuses a role that could bypass it", async () => {
    const { rows } = await sql.query("SELECT c.table_name AS name, k.relrowsecurity AND k.relforcerowsecurity AS forced, (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'aao' AND p.tablename = c.table_name AND p.qual IS NOT NULL AND p.with_check IS NOT NULL) = 1 AS policy FROM information_schema.columns c JOIN pg_class k ON k.oid = ('aao.' || c.table_name)::regclass WHERE c.table_schema = 'aao' AND c.column_name = 'tenant_id'");
    expect(rows.length).toBeGreaterThanOrEqual(17);
    expect(rows.filter((row) => !row.forced || !row.policy)).toEqual([]);
    const { rows: keys } = await sql.query("SELECT indexrelid::regclass::text AS name FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0] WHERE t.relnamespace = 'aao'::regnamespace AND EXISTS (SELECT 1 FROM pg_attribute c WHERE c.attrelid = t.oid AND c.attname = 'tenant_id') AND a.attname <> 'tenant_id'");
    // Only the two generated row numbers do not start with the tenant.
    expect(keys.map((row) => row.name).sort()).toEqual(["aao.admin_events_pkey", "aao.job_events_pkey", "aao.jobs_pkey"]);
    await expect(tenancy(newProject(), databaseUrl).check()).rejects.toThrow("not a superuser");
  });

  it("does not depend on the policies: the queries alone keep tenants apart", async () => {
    // A superuser is not bound by row-level security.
    const shared = tenancy(newProject(), databaseUrl);
    const [a, b] = [shared.forTenant("tenant-a"), shared.forTenant("tenant-b")];
    await queue(a, "run.a");
    expect((await b.backend.queue.latest()).size).toBe(0);
    expect(await b.backend.queue.claim({ workerId: "worker.a", leaseMs: 30_000 })).toBeUndefined();
    await a.directory.signIn({ actorId: "user.alice", roles: ["admin"] }, { idHash: hash("s"), expiresAt: Date.now() + 60_000 });
    expect(await b.directory.members()).toEqual([]);
    expect(await b.directory.session(hash("s"))).toBeUndefined();
  });

  it("refuses the local tenant and unsafe names", () => {
    for (const name of ["default", "", "Tenant", "a b", "a';--", "-a", "a".repeat(64)]) expect(() => tenancy().forTenant(name)).toThrow();
  });
});

describe("the requester of a Run", () => {
  it("is required, and a host that acts as someone else cannot create the Run", async () => {
    const scope = tenancy().forTenant("tenant-a");
    expect(await codeOf(scope.backend.transact({ runId: "run.a" }, (transaction) => transaction.enqueue({ runId: "run.a", ...WORKFLOW, payload: { kind: "start", values: {} } })))).toBe("DURABILITY_INVALID_INPUT");
    await expect(execute(scope, "run.b")).rejects.toThrow("DURABLE_RUN_OWNER_MISMATCH");
    expect(await scope.backend.store.getRun("run.b")).toBeUndefined();
  });

  it("returns the same Run for a repeated request key, and refuses the key for another request", async () => {
    const { backend } = tenancy(newProject(), runtimeUrl, 4).forTenant("tenant-a");
    const once = (runId: string, requesterId: string, digest = "d") => backend.transact({ runId }, (transaction) => transaction.startOnce({ requesterId, keyHash: "k", digest }));
    const race = await Promise.all(Array.from({ length: 6 }, (_, index) => once(`run.${index}`, "user.alice")));
    expect(race.filter((item) => item.first)).toHaveLength(1);
    expect(new Set(race.map((item) => item.runId)).size).toBe(1);
    expect((await once("run.bob", "user.bob")).first).toBe(true);
    expect(await codeOf(once("run.z", "user.alice", "other"))).toBe("DURABILITY_CONFLICT");
  });
});

describe("members, sessions, and keys", () => {
  const signIn = (scope: TenantScope, actorId: string, session: string, roles = ["requester"] as ("requester" | "reviewer" | "admin")[], ttl = 60_000) =>
    scope.directory.signIn({ actorId, roles }, { idHash: hash(session), expiresAt: Date.now() + ttl });

  it("applies new roles to open sessions, and disabling a member ends them at once", async () => {
    const scope = tenancy().forTenant("tenant-a");
    await signIn(scope, "user.alice", "one", ["requester", "reviewer"]);
    await signIn(scope, "user.alice", "two", ["requester"]);
    expect((await scope.directory.session(hash("one")))!.member.roles).toEqual(["requester"]);
    await signIn(scope, "user.alice", "old", ["requester"], -1);
    expect(await scope.directory.session(hash("old"))).toBeUndefined();
    expect(await scope.directory.setMemberStatus("user.alice", "disabled", "user.root")).toBe(true);
    expect(await scope.directory.session(hash("one"))).toBeUndefined();
    expect(await signIn(scope, "user.alice", "three")).toBeUndefined();
    expect(await scope.directory.participants(["user.alice"])).toEqual([]);
    expect(await scope.directory.setMemberStatus("user.nobody", "disabled", "user.root")).toBe(false);
  });

  it("keeps only the hash of a key, and tells an expired key from a revoked one", async () => {
    const projectId = newProject();
    const scope = tenancy(projectId).forTenant("tenant-a");
    await signIn(scope, "user.root", "root", ["admin"]);
    const secret = randomBytes(32).toString("base64url");
    await scope.directory.createApiKey({ keyId: "k1", secretHash: hash(secret), name: "nightly", createdBy: "user.root", expiresAt: Date.now() - 1 });
    expect((await scope.directory.apiKey("k1"))!.usable).toBe(false);
    expect(await scope.directory.participants(["apikey.k1"])).toEqual([{ principal: { id: "apikey.k1", type: "service" }, roles: ["requester"], createdBy: "user.root" }]);
    expect(await scope.directory.revokeApiKey("k1", "user.root")).toBe(true);
    expect(await scope.directory.participants(["apikey.k1"])).toEqual([]);
    const stored = JSON.stringify((await sql.query("SELECT * FROM aao.api_keys WHERE project_id = $1", [projectId])).rows);
    expect(stored).not.toContain(secret);
    expect((await sql.query("SELECT type, actor_id, subject_id FROM aao.admin_events WHERE project_id = $1 ORDER BY 1", [projectId])).rows).toEqual([
      { type: "api_key.created", actor_id: "user.root", subject_id: "k1" }, { type: "api_key.revoked", actor_id: "user.root", subject_id: "k1" }]);
  });

  it("answers a sign-in attempt once", async () => {
    const { logins } = tenancy();
    await logins.begin({ idHash: hash("attempt"), data: { state: "s" }, expiresAt: Date.now() + 60_000 });
    const answers = await Promise.all([logins.take(hash("attempt")), logins.take(hash("attempt"))]);
    expect(answers.filter(Boolean)).toEqual([{ state: "s" }]);
    await logins.begin({ idHash: hash("late"), data: {}, expiresAt: Date.now() - 1 });
    expect(await logins.take(hash("late"))).toBeUndefined();
  });
});

describe("migration 0002", () => {
  it("keeps the data of a Sprint 43 database under the local tenant", async () => {
    const name = `aao_upgrade_${randomBytes(4).toString("hex")}`;
    await sql.query(`CREATE DATABASE ${name}`);
    const url = new URL(databaseUrl);
    url.pathname = `/${name}`;
    const pool = createPool({ connectionString: url.href, poolSize: 1 });
    try {
      await migrate(pool, loadMigrations().slice(0, 1));
      await pool.query(`INSERT INTO aao.runs (project_id, run_id, manifest) VALUES ('p', 'r', '{"requester":{"id":"demo.analyst","type":"user"}}')`);
      await pool.query("INSERT INTO aao.checkpoints (project_id, run_id, sequence, checkpoint) VALUES ('p', 'r', 0, '{}')");
      await pool.query(`INSERT INTO aao.jobs (project_id, run_id, workflow_id, workflow_version, kind, payload) VALUES ('p', 'r', 'w', '1', 'start', '{}')`);
      await pool.query(`INSERT INTO aao.remote_deliveries (project_id, approval_id, delivery) VALUES ('p', 'a', '{"reviewerId":"demo.manager"}')`);
      const sprint44 = loadMigrations().slice(0, 2);
      expect(await migrate(pool, sprint44)).toEqual({ applied: [2], version: 2 });
      expect(await migrate(pool, sprint44)).toEqual({ applied: [], version: 2 });
      expect((await pool.query("SELECT r.tenant_id, r.requester_id, j.requester_type, d.reviewer_id, c.sequence FROM aao.runs r JOIN aao.jobs j USING (run_id) JOIN aao.checkpoints c USING (run_id) CROSS JOIN aao.remote_deliveries d")).rows)
        .toEqual([{ tenant_id: "default", requester_id: "demo.analyst", requester_type: "user", reviewer_id: "demo.manager", sequence: 0 }]);
      await expect(pool.query("INSERT INTO aao.runs (project_id, run_id, manifest) VALUES ('p', 'x', '{}')")).rejects.toMatchObject({ code: "23502" });
    } finally {
      await pool.end();
      await sql.query(`DROP DATABASE ${name} WITH (FORCE)`);
    }
  });
});
