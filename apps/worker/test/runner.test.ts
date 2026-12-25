import { afterEach, describe, expect, it, vi } from "vitest";
import { DurabilityError, type DurableJob, type JobLease, type JobSettlement } from "@aao/durability";
import { createJobRunner } from "../src/runner.js";

afterEach(() => { vi.useRealTimers(); });

const job = (id: number, over: Partial<DurableJob> = {}): DurableJob => ({ jobId: `job.${id}`, runId: `run.${id}`, workflowId: "flow", workflowVersion: "1.0.0", payload: { kind: "start", values: {} }, state: "leased", attempt: 1, retryCount: 0, leaseEpoch: 1, workerId: "worker.a", availableAt: "T", createdAt: "T", updatedAt: "T", ...over });
const DONE: JobSettlement = { state: "done" };
const gate = () => { let open!: () => void; const passed = new Promise<void>((resolve) => { open = resolve; }); return { open, passed }; };

function world(options: { jobs?: DurableJob[]; execute?: (job: DurableJob) => Promise<JobSettlement>; claim?: () => Promise<DurableJob | undefined>; heartbeat?: () => Promise<boolean>; concurrency?: number } = {}) {
  vi.useFakeTimers();
  const waiting = [...(options.jobs ?? [])];
  const logged: { event: string; code?: unknown }[] = [];
  const released: JobLease[] = [];
  const claim = vi.fn(options.claim ?? (async () => waiting.shift()));
  const heartbeat = vi.fn(options.heartbeat ?? (async () => true));
  const runner = createJobRunner({
    backends: [{ tenantId: "default", queue: { claim, heartbeat, release: async (lease) => { released.push(lease); return true; }, latest: async () => new Map() }, runLeased: (_job, work) => work() }],
    execute: options.execute ?? (async () => DONE), workerId: "worker.a", concurrency: options.concurrency ?? 2, pollMs: 100, leaseMs: 1_000, heartbeatMs: 300,
    log: (event, extra) => { logged.push({ event, ...extra }); },
  });
  return { runner, claim, heartbeat, released, logged, events: () => logged.map((entry) => entry.event), tick: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

describe("job runner", () => {
  it("never holds more jobs than its concurrency, and claims again as soon as one ends", async () => {
    const gates = [gate(), gate(), gate()];
    const seen: string[] = [];
    const { runner, tick } = world({ jobs: [job(0), job(1), job(2)], execute: async (item) => { seen.push(item.jobId); await gates[Number(item.jobId.slice(4))]!.passed; return DONE; } });
    runner.start();
    await tick(500);
    expect(seen).toEqual(["job.0", "job.1"]);
    gates[0]!.open();
    await tick(0);
    expect(seen).toEqual(["job.0", "job.1", "job.2"]);
    expect(runner.status().active).toBe(2);
  });

  it("keeps the lease alive while it works, and stops when the lease is lost", async () => {
    const held = gate();
    let alive = true;
    const { runner, heartbeat, events, tick } = world({ jobs: [job(1)], execute: async () => { await held.passed; return DONE; }, heartbeat: async () => alive });
    runner.start();
    await tick(950);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    alive = false;
    await tick(2_000);
    expect(heartbeat).toHaveBeenCalledTimes(4);
    expect(events().filter((event) => event === "lease_lost")).toHaveLength(1);
  });

  it("abandons a job whose lease was lost and goes on with the next one", async () => {
    const { runner, logged, tick } = world({ jobs: [job(1), job(2)], concurrency: 1, execute: async (item) => { if (item.jobId === "job.1") throw new DurabilityError("DURABILITY_LEASE_LOST"); return DONE; } });
    runner.start();
    await tick(200);
    expect(logged.filter((entry) => entry.event === "job_abandoned" || entry.event === "job_settled")).toMatchObject([{ event: "job_abandoned", code: "DURABILITY_LEASE_LOST" }, { event: "job_settled" }]);
  });

  it("logs a code, never the text of an error", async () => {
    const { runner, logged, tick } = world({ claim: async () => { throw new Error("postgres://user:hunter2@db refused"); } });
    runner.start();
    await tick(50);
    expect(logged[0]?.event).toBe("claim_failed");
    expect(JSON.stringify(logged)).not.toContain("hunter2");
  });

  it("backs off while the database is away and recovers", async () => {
    let up = false;
    const { runner, claim, tick } = world({ claim: async () => { if (!up) throw new DurabilityError("DURABILITY_IO_FAILED"); return undefined; } });
    runner.start();
    await tick(3_000);
    // 0, 200, 600, 1400, 3000 instead of every 100 ms.
    expect(claim.mock.calls.length).toBeLessThanOrEqual(5);
    up = true;
    await tick(10_000);
    expect(runner.status().claimFailures).toBe(0);
  });

  it("on stop claims nothing more and waits for running work", async () => {
    const held = gate();
    const { runner, claim, released, tick } = world({ jobs: [job(1)], execute: async () => { await held.passed; return DONE; } });
    runner.start();
    await tick(0);
    const stopped = runner.stop(5_000);
    const claims = claim.mock.calls.length;
    await tick(1_000);
    held.open();
    await tick(0);
    expect(await stopped).toEqual({ released: 0 });
    expect(claim.mock.calls.length).toBe(claims);
    expect(released).toEqual([]);
  });

  it("gives unfinished work back with its own lease when the time is up", async () => {
    const { runner, released, tick } = world({ jobs: [job(1, { leaseEpoch: 7 })], execute: () => new Promise(() => undefined) });
    runner.start();
    await tick(0);
    const stopped = runner.stop(500);
    await tick(500);
    expect(await stopped).toEqual({ released: 1 });
    expect(released).toEqual([{ jobId: "job.1", workerId: "worker.a", leaseEpoch: 7 }]);
  });

  it("takes jobs from its tenants in turn, and runs each one as its own tenant", async () => {
    vi.useFakeTimers();
    const waiting: Record<string, DurableJob[]> = { "tenant-a": [job(1), job(2), job(3)], "tenant-b": [job(4)], "tenant-c": [] };
    const order: string[] = [];
    const runner = createJobRunner({
      backends: Object.entries(waiting).map(([tenantId, jobs]) => ({
        tenantId, runLeased: (_job: DurableJob, work: () => Promise<JobSettlement>) => work(),
        queue: { claim: async () => jobs.shift(), heartbeat: async () => true, release: async () => true, latest: async () => new Map() },
      })),
      execute: async (item, tenantId) => { order.push(`${tenantId}:${item.jobId}`); return DONE; },
      workerId: "worker.a", concurrency: 1, pollMs: 100, leaseMs: 1_000, heartbeatMs: 300, log: () => undefined,
    });
    runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(order).toEqual(["tenant-a:job.1", "tenant-b:job.4", "tenant-a:job.2", "tenant-a:job.3"]);
  });
});
