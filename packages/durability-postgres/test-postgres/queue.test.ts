import { describe, expect, it } from "vitest";
import { emitAuditSafely } from "@aao/contracts";
import { bob, clockAt, createEffects, initial, world } from "../../durability/test/fixtures.js";
import { createPool, loadMigrations, migrate } from "../src/index.js";
import { DONE, WORKFLOW, backendFor, claim, codeOf, databaseUrl, enqueue, expireLeases, leased, newProject, sql } from "./support.js";

const at = (sequence: number, checkpoint: object) => ({ ...checkpoint, sequence, checkpointId: `checkpoint.${String(sequence).padStart(6, "0")}` }) as never;
const waiting = async (backend: ReturnType<typeof backendFor>, runId: string) => {
  const effects = createEffects();
  const w = world({ root: "unused", effects, clock: clockAt(0), store: backend.store });
  await w.host.execute({ runId, initialState: initial(runId) });
  return { ...w, effects };
};

describe("job queue", () => {
  it("gives each job to one worker, however many claim at once", async () => {
    const projectId = newProject();
    const backends = Array.from({ length: 4 }, () => backendFor(projectId));
    await Promise.all(Array.from({ length: 24 }, (_, index) => enqueue(backends[index % 4]!, `run.${index}`)));
    const claimed = (await Promise.all(Array.from({ length: 40 }, (_, index) => backends[index % 4]!.queue.claim({ workerId: `worker.${index % 4}`, leaseMs: 30_000 })))).filter((job) => job !== undefined);
    // A claim that finds every candidate locked returns nothing, so finish the rest one by one.
    for (let job = await backends[0]!.queue.claim({ workerId: "worker.0", leaseMs: 30_000 }); job; job = await backends[0]!.queue.claim({ workerId: "worker.0", leaseMs: 30_000 })) claimed.push(job);
    expect(claimed.map((job) => job.runId).sort()).toEqual(Array.from({ length: 24 }, (_, index) => `run.${index}`).sort());
    expect(claimed.every((job) => job.attempt === 1 && job.leaseEpoch === 1 && job.reclaimedFromWorkerId === undefined)).toBe(true);
  });

  it("runs the jobs of one Run in order and never two at a time", async () => {
    const backend = backendFor(newProject());
    const first = await enqueue(backend, "run.a");
    const second = await enqueue(backend, "run.a", { kind: "resume", trigger: "manual" });
    const job = await claim(backend);
    expect(job.jobId).toBe(first.jobId);
    expect(await backend.queue.claim({ workerId: "worker.b", leaseMs: 30_000 })).toBeUndefined();
    await backend.runLeased(job, async () => DONE);
    expect((await claim(backend, "worker.b")).jobId).toBe(second.jobId);
  });

  it("starts a Run once", async () => {
    const backend = backendFor(newProject());
    await enqueue(backend, "run.a");
    expect(await codeOf(enqueue(backend, "run.a"))).toBe("DURABLE_RUN_ALREADY_EXISTS");
  });

  it("waits for the backoff, then counts the retry", async () => {
    const backend = backendFor(newProject());
    await enqueue(backend, "run.a");
    await backend.runLeased(await claim(backend), async () => ({ state: "retry", code: "RATE_LIMITED", delayMs: 400 }));
    expect(await backend.queue.claim({ workerId: "worker.a", leaseMs: 30_000 })).toBeUndefined();
    expect((await backend.queue.latest(["run.a"])).get("run.a")).toMatchObject({ state: "queued", retryCount: 1, lastErrorCode: "RATE_LIMITED" });
    await new Promise((done) => setTimeout(done, 450));
    expect(await claim(backend)).toMatchObject({ attempt: 2, retryCount: 1, leaseEpoch: 2 });
  });

  it("extends only an active lease", async () => {
    const projectId = newProject();
    const backend = backendFor(projectId);
    await enqueue(backend, "run.a");
    const job = await claim(backend);
    const lease = { jobId: job.jobId, workerId: "worker.a", leaseEpoch: job.leaseEpoch };
    expect(await backend.queue.heartbeat(lease, 30_000)).toBe(true);
    expect(await backend.queue.heartbeat({ ...lease, leaseEpoch: 2 }, 30_000)).toBe(false);
    expect(await backend.queue.heartbeat({ ...lease, workerId: "worker.b" }, 30_000)).toBe(false);
    await expireLeases(projectId);
    // An expired lease is lost even if nobody took the job yet.
    expect(await backend.queue.heartbeat(lease, 30_000)).toBe(false);
    expect(await backend.queue.release(lease)).toBe(false);
  });
});

describe("fencing", () => {
  it("rejects every write of a worker that lost its lease, and reports the takeover once", async () => {
    const projectId = newProject();
    const [a, b] = [backendFor(projectId), backendFor(projectId)];
    await enqueue(a, "run.a");
    const jobA = await claim(a, "worker.a");
    const zombie: Record<string, string | undefined> = {};
    const outcome = codeOf(a.runLeased(jobA, async () => {
      await waiting(a, "run.a");
      const latest = (await a.store.getLatestCheckpoint("run.a"))!;
      await expireLeases(projectId);
      const jobB = await claim(b, "worker.b");
      expect(jobB).toMatchObject({ jobId: jobA.jobId, attempt: 2, leaseEpoch: 2, reclaimedFromWorkerId: "worker.a" });
      await b.runLeased(jobB, async () => {
        // Same Run, both workers awake: only the holder of epoch 2 can write.
        zombie.checkpoint = await codeOf(a.store.writeCheckpoint(at(3, latest)));
        await b.store.writeCheckpoint(at(3, latest));
        zombie.operation = await codeOf(a.store.beginOperation({ schemaVersion: 1, operationId: "op.s3.a1", runId: "run.a", nodeId: "draft", kind: "tool", step: 3, stateRevision: 1, attempt: 1, maxAttempts: 1, recoveryReplayCount: 0, status: "STARTED", startedAt: "2026-10-08T12:00:00.000Z" }));
        zombie.lease = await codeOf(a.store.assertLease!("run.a"));
        return DONE;
      });
      return DONE;
    }));
    expect(await outcome).toBe("DURABILITY_LEASE_LOST");
    expect(zombie).toEqual({ checkpoint: "DURABILITY_LEASE_LOST", operation: "DURABILITY_LEASE_LOST", lease: "DURABILITY_LEASE_LOST" });
    expect((await b.store.getLatestCheckpoint("run.a"))!.sequence).toBe(3);
    const { events, valid } = await b.readAudit(["run.a"]);
    expect(valid).toBe(true);
    expect(events.filter((event) => event.type === "run.execution.reclaimed").map((event) => event.payload)).toEqual([{ jobId: jobA.jobId, workerId: "worker.b", reclaimedFromWorkerId: "worker.a", attempt: 2, leaseEpoch: 2 }]);
    expect((await b.readTrace("run.a")).length === 0 || (await b.readTrace("run.a")).some((event) => event.type === "run.reclaimed")).toBe(true);
    expect((await b.queue.latest(["run.a"])).get("run.a")).toMatchObject({ state: "done", workerId: "worker.b", reclaimedFromWorkerId: "worker.a" });
  });

  it("reports takeovers that crashed before they could report themselves", async () => {
    const projectId = newProject();
    const backend = backendFor(projectId);
    await enqueue(backend, "run.a");
    for (const worker of ["worker.a", "worker.b", "worker.c"]) { await claim(backend, worker); await expireLeases(projectId); }
    await backend.runLeased(await claim(backend, "worker.d"), async () => ({ state: "parked", code: "ATTEMPTS_EXHAUSTED" }));
    const { events, valid } = await backend.readAudit(["run.a"]);
    expect(valid).toBe(true);
    expect(events.map((event) => [event.type, event.actor.id])).toEqual([["run.execution.reclaimed", "worker.b"], ["run.execution.reclaimed", "worker.c"], ["run.execution.reclaimed", "worker.d"], ["run.execution.parked", "worker.d"]]);
  });
});

describe("decisions", () => {
  const decided = async () => {
    const projectId = newProject();
    const backend = backendFor(projectId);
    const w = await leased(backend, "run.a", () => waiting(backend, "run.a"));
    const approvalId = (await backend.snapshot()).approvals.list!()[0]!.approvalId;
    return { projectId, backend, w, approvalId };
  };
  const auditDecision = (backend: ReturnType<typeof backendFor>, approvalId: string) => emitAuditSafely(backend.audit, { type: "approval.resolution_denied", runId: "run.a", actor: bob, target: { kind: "approval", runId: "run.a", nodeId: "approval", approvalId }, key: { approvalId, reasonCode: "TEST" }, payload: { nodeId: "approval", requestedDecision: "approved", reasonCode: "TEST" } } as never);

  it("commits the decision, its evidence, the used link, and the job together", async () => {
    const { backend, w, approvalId } = await decided();
    await backend.transact({ approvalId }, async (transaction) => {
      expect(await transaction.consumeRemoteToken("token.1", Date.now() + 60_000)).toBe(true);
      w.approvals.approve(approvalId, bob);
      await transaction.enqueue({ runId: "run.a", ...WORKFLOW, payload: { kind: "resume", trigger: "approval", approvalId } });
    });
    expect((await backend.snapshot()).approvals.get(approvalId)!.status).toBe("approved");
    expect(await backend.remote.isTokenUsed("token.1")).toBe(true);
    expect((await backend.queue.latest()).get("run.a")).toMatchObject({ state: "queued", payload: { kind: "resume", trigger: "approval", approvalId } });
  });

  it("commits none of it when any part fails", async () => {
    const { projectId, backend, w, approvalId } = await decided();
    const before = (await backend.queue.latest()).get("run.a");
    // The last statement fails, after everything else already ran.
    expect(await codeOf(backend.transact({ approvalId }, async (transaction) => {
      await transaction.consumeRemoteToken("token.1", Date.now() + 60_000);
      w.approvals.approve(approvalId, bob);
      auditDecision(backend, approvalId);
      await transaction.enqueue({ runId: "run.a", ...WORKFLOW, payload: { kind: "resume", trigger: "approval", approvalId } });
      throw new Error("process died");
    }))).toBe("Error: process died");
    // Audit cannot be stored: another writer already used the next sequence with foreign content.
    await sql.query("INSERT INTO aao.audit_events (tenant_id, project_id, stream_id, sequence, event_id, event) VALUES ('default', $1, 'run:run.a', 0, 'foreign', '{}')", [projectId]);
    expect(await codeOf(backend.transact({ approvalId }, async (transaction) => {
      await transaction.consumeRemoteToken("token.1", Date.now() + 60_000);
      w.approvals.approve(approvalId, bob);
      auditDecision(backend, approvalId);
      await transaction.enqueue({ runId: "run.a", ...WORKFLOW, payload: { kind: "resume", trigger: "approval", approvalId } });
    }))).toBe("DURABILITY_IO_FAILED");
    expect((await backend.snapshot()).approvals.get(approvalId)!.status).toBe("pending");
    expect(await backend.remote.isTokenUsed("token.1")).toBe(false);
    expect((await backend.queue.latest()).get("run.a")).toEqual(before);
  });

  it("lets one of many simultaneous decisions win", async () => {
    const { projectId, approvalId } = await decided();
    const results = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const backend = backendFor(projectId);
      const w = world({ root: "unused", effects: createEffects(), clock: clockAt(100 + index), store: backend.store });
      return backend.transact({ approvalId }, async (transaction) => {
        try { w.approvals[index % 2 === 0 ? "approve" : "reject"](approvalId, bob); } catch { return "refused"; }
        await transaction.enqueue({ runId: "run.a", ...WORKFLOW, payload: { kind: "resume", trigger: "approval", approvalId } });
        return "decided";
      });
    }));
    expect(results.filter((result) => result === "decided")).toHaveLength(1);
    expect((await sql.query("SELECT 1 FROM aao.jobs WHERE project_id = $1 AND kind = 'resume'", [projectId])).rowCount).toBe(1);
  });
});

describe("migrations", () => {
  it("applies once under concurrency and refuses a changed or unknown history", async () => {
    const admin = createPool({ connectionString: databaseUrl, poolSize: 1 });
    const name = `aao_migrate_${Date.now()}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(databaseUrl);
    url.pathname = `/${name}`;
    const pools = [1, 2, 3].map(() => createPool({ connectionString: url.href, poolSize: 1 }));
    try {
      const results = await Promise.all(pools.map((pool) => migrate(pool)));
      expect(results.map((result) => result.applied.length).sort()).toEqual([0, 0, loadMigrations().length]);
      const changed = loadMigrations().map((migration) => ({ ...migration, checksum: "0".repeat(64) }));
      await expect(migrate(pools[0]!, changed)).rejects.toThrow("differs");
      await expect(migrate(pools[0]!, [])).rejects.toThrow("newer");
      const broken = [...loadMigrations(), { version: loadMigrations().length + 1, name: "broken", checksum: "1".repeat(64), sql: "CREATE TABLE aao.half (id int); SELECT 1/0;" }];
      await expect(migrate(pools[0]!, broken)).rejects.toThrow();
      expect((await pools[0]!.query("SELECT to_regclass('aao.half') AS half")).rows[0].half).toBeNull();
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});

describe("a lost connection", () => {
  it("between two statements of a transaction fails that transaction only, not the process", async () => {
    const backend = backendFor(newProject());
    const uncaught: unknown[] = [];
    const listener = (error: unknown) => { uncaught.push(error); };
    const others = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException").on("uncaughtException", listener);
    try {
      const cut = backend.transact({ runId: "run.a" }, async (transaction) => {
        // This transaction holds the Run's lock and sends nothing, as while a model or a target system answers.
        await sql.query("SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())");
        await new Promise((done) => setTimeout(done, 200));
        return transaction.activeJobs();
      });
      expect(await codeOf(cut)).toBe("DURABILITY_IO_FAILED");
      expect(uncaught).toEqual([]);
    } finally {
      process.removeListener("uncaughtException", listener);
      for (const other of others) process.on("uncaughtException", other);
    }
    expect((await enqueue(backend, "run.a")).runId).toBe("run.a");
  });
});
