import { describe, expect, it } from "vitest";
import { COMPLETE_AUDIT, SHORT_LEASE, stack, useStack, waitingRun, type Studio } from "./flow.js";
import { until } from "./harness.js";

/**
 * Scenarios 1 and 2: a crash between decision and resume, and one in the middle of a write, with real processes and a real Postgres (ADR-051). The CRM and the
 * model are HTTP doubles, so none of this is live provider evidence.
 */
describe("1. crash between approval and resume", () => {
  it.each(["Studio", "remote link"] as const)("a decision from %s survives with no worker, and the next worker applies it once", async (channel) => {
    await useStack();
    const studio = await stack.startStudio();
    const request = await waitingRun(studio, "run.one");

    const decided = channel === "Studio"
      ? await studio.asReviewer(`/approvals/${request.approvalId}/resolve`, { decision: "approved", expectedFingerprint: request.payloadDigest })
      : await studio.decide(request.links.approve.split("#")[1]!);
    expect(decided.status).toBe(200);
    await studio.kill();

    // The decision and the job were stored together, so no process needs to remember anything.
    expect(await stack.job("run.one")).toMatchObject({ state: "queued", attempt: 0, payload: { kind: "resume", trigger: "approval", approvalId: request.approvalId } });
    expect(stack.espo).toMatchObject({ puts: 0, applied: 0 });

    await stack.startWorker("worker.a");
    await stack.reaches("run.one", "COMPLETED");
    await stack.settled("run.one", "done");
    expect(stack.espo).toMatchObject({ puts: 1, applied: 1, account: { type: "Partner", versionNumber: 5 } });
    const audit = await stack.audit("run.one");
    expect(audit.map((event) => event.type)).toEqual(COMPLETE_AUDIT);
    expect(audit.find((event) => event.type === "run.resumed")).toMatchObject({ actor: { id: "worker:worker.a", type: "service" }, payload: { trigger: "approval" } });
  });
});

describe("2. crash in the middle of the write", () => {
  const approve = async (studio: Studio, runId: string) => {
    const request = await waitingRun(studio, runId);
    expect((await studio.asReviewer(`/approvals/${request.approvalId}/resolve`, { decision: "approved", expectedFingerprint: request.payloadDigest })).body.resumed).toMatchObject({ status: "QUEUED" });
  };

  it("the write landed but its answer was lost: the next worker proves it and does not write again", async () => {
    await useStack();
    const studio = await stack.startStudio();
    await approve(studio, "run.landed");
    stack.espo.nextPuts.push({ status: 200, applyFirst: true, delayMs: 60_000 });
    const lost = await stack.startWorker("worker.a", SHORT_LEASE);
    await until("the write to land", () => stack.espo.applied === 1);
    await lost.kill();

    await stack.startWorker("worker.b", SHORT_LEASE);
    await stack.reaches("run.landed", "COMPLETED");
    const job = await stack.settled("run.landed", "done");
    expect(job).toMatchObject({ workerId: "worker.b", attempt: 2, leaseEpoch: 2, reclaimedFromWorkerId: "worker.a" });
    expect(stack.espo).toMatchObject({ puts: 1, applied: 1, account: { type: "Partner" } });

    const facts = { workerId: "worker.b", reclaimedFromWorkerId: "worker.a", attempt: 2, leaseEpoch: 2 };
    expect((await stack.audit("run.landed")).find((event) => event.type === "run.execution.reclaimed")?.payload).toMatchObject(facts);
    expect((await stack.trace("run.landed")).find((event) => event.type === "run.reclaimed")?.payload).toMatchObject(facts);
    expect((await studio.get("/runs/run.landed")).execution).toMatchObject({ state: "done", ...facts });
  });

  it("a paused worker wakes up after the takeover: every late write of it is refused", async () => {
    await useStack();
    const studio = await stack.startStudio();
    await approve(studio, "run.zombie");
    stack.espo.nextPuts.push({ status: 200, applyFirst: true, delayMs: 500 });
    const zombie = await stack.startWorker("worker.a", SHORT_LEASE);
    await until("the write to land", () => stack.espo.applied === 1);
    zombie.signal("SIGSTOP");

    await stack.startWorker("worker.b", SHORT_LEASE);
    await stack.reaches("run.zombie", "COMPLETED");
    await stack.settled("run.zombie", "done");
    const before = { audit: await stack.audit("run.zombie"), trace: await stack.trace("run.zombie"), checkpoint: await stack.backend.store.getLatestCheckpoint("run.zombie") };

    zombie.signal("SIGCONT");
    const abandoned = await until("the paused worker to give up", () => zombie.events("job_abandoned")[0]);
    expect(abandoned).toMatchObject({ code: "DURABILITY_LEASE_LOST", lease_epoch: 1 });
    expect({ audit: await stack.audit("run.zombie"), trace: await stack.trace("run.zombie"), checkpoint: await stack.backend.store.getLatestCheckpoint("run.zombie") }).toEqual(before);
    expect(stack.espo).toMatchObject({ puts: 1, applied: 1 });
  });

  it("a request that is still on its way when the worker dies is refused by the CRM when it arrives late", async () => {
    await useStack();
    const studio = await stack.startStudio();
    await approve(studio, "run.late");
    stack.espo.nextPuts.push({ status: 200, arriveAfterMs: 5_000 });
    const lost = await stack.startWorker("worker.a", SHORT_LEASE);
    await until("the request to leave", () => stack.espo.puts === 1);
    const sentAt = Date.now();
    await lost.kill();

    await stack.startWorker("worker.b", SHORT_LEASE);
    await stack.reaches("run.late", "COMPLETED");
    expect(Date.now() - sentAt).toBeLessThan(5_000);
    await new Promise((done) => setTimeout(done, Math.max(0, sentAt + 5_500 - Date.now())));
    // Two requests, one change. The version check at the CRM is what stops the late one, not AAO.
    expect(stack.espo).toMatchObject({ puts: 2, applied: 1, account: { type: "Partner", versionNumber: 5 } });
  });
});
