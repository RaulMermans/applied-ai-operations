import { describe, expect, inject, it } from "vitest";
import { createPool } from "@aao/durability-postgres";
import { COMPLETE_AUDIT, stack, start, useStack, waitingRun } from "./flow.js";

/**
 * Scenarios 3 and 4: several workers at once, and a restart of everything during the wait, with real processes and a real Postgres (ADR-051). The CRM and the
 * model are HTTP doubles, so none of this is live provider evidence.
 */
describe("3. several workers at once", () => {
  it("run many Runs with simultaneous decisions: no duplicate, no lost Audit event, no deadlock", async () => {
    await useStack(8);
    const admin = createPool({ connectionString: inject("databaseUrl"), poolSize: 1 });
    const deadlocks = async () => Number((await admin.query<{ deadlocks: string }>("SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()")).rows[0]!.deadlocks);
    try {
      const before = await deadlocks();
      const studio = await stack.startStudio();
      const workers = [await stack.startWorker("worker.a"), await stack.startWorker("worker.b"), await stack.startWorker("worker.c")];
      const runs = stack.ids.map((id) => ({ runId: `run.${id}`, accountId: id }));
      await Promise.all(runs.map((run) => start(studio, run.runId, run.accountId)));
      const requests = await Promise.all(runs.map((run) => stack.request(run.runId)));

      // Each reviewer clicks twice while the webhook receiver answers too. All at the same moment.
      const answers = await Promise.all(requests.flatMap((request) => [request.links.approve.split("#")[1]!, request.links.approve.split("#")[1]!, request.callback.approveToken].map((token) => studio.decide(token).then((reply) => ({ runId: request.runId, ...reply })))));
      for (const { runId } of runs) expect(answers.filter((answer) => answer.runId === runId && answer.status === 200), runId).toHaveLength(1);
      await Promise.all(runs.map((run) => stack.reaches(run.runId, "COMPLETED")));
      await Promise.all(runs.map((run) => stack.settled(run.runId, "done")));

      expect(stack.espo).toMatchObject({ puts: 8, applied: 8 });
      for (const account of [stack.espo.account, ...Object.values(stack.espo.others)]) expect(account).toMatchObject({ type: "Partner", versionNumber: 5 });
      const shapes = await Promise.all(runs.map(async (run) => {
        const audit = await stack.audit(run.runId);
        expect(audit.map((event) => event.sequence)).toEqual(audit.map((_, index) => index));
        return audit.map((event) => event.type).filter((type) => type !== "approval.resolution_denied");
      }));
      for (const shape of shapes) expect(shape).toEqual(COMPLETE_AUDIT);
      expect(new Set(workers.flatMap((worker) => worker.events("job_claimed").map((event) => `${String(event.job_id)}`))).size).toBe(16);
      expect(workers.flatMap((worker) => worker.events("job_abandoned"))).toEqual([]);
      // Postgres publishes its counters about once a second.
      await new Promise((done) => setTimeout(done, 1_200));
      expect(await deadlocks()).toBe(before);
    } finally {
      await admin.end();
    }
  });
});

describe("4. restart of everything during the wait", () => {
  it("an edited approval after the restart resumes with exactly the edited payload", async () => {
    await useStack();
    const first = await stack.startStudio();
    const request = await waitingRun(first, "run.restart");
    await first.kill();

    const studio = await stack.startStudio();
    await stack.startWorker("worker.new");
    const edited = await studio.asReviewer(`/approvals/${request.approvalId}/edit-and-approve`, { expectedFingerprint: request.payloadDigest, reason: "They resell to others.", changes: [{ path: "arguments.newType", value: "Reseller" }] });
    expect(edited.body).toMatchObject({ status: "approved", resumed: { status: "QUEUED" } });
    await stack.reaches("run.restart", "COMPLETED");
    await stack.settled("run.restart", "done");

    expect(stack.espo).toMatchObject({ puts: 1, applied: 1, account: { type: "Reseller" } });
    const { outbox, execution } = await studio.get("/runs/run.restart");
    // `verified` means that the Audit digests match the stored edit.
    expect(outbox[0]).toMatchObject({ status: "approved", evidence: "verified", changes: [{ path: "arguments.newType", proposed: "Partner", approved: "Reseller" }], resumed: { trigger: "approval" } });
    expect(execution).toMatchObject({ state: "done", workerId: "worker.new" });
  });
});
