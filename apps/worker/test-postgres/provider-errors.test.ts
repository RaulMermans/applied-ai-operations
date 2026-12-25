import { describe, expect, it } from "vitest";
import { count, stack, useStack, waitingRun } from "./flow.js";
import { until } from "./harness.js";

/**
 * Scenario 5 and the worker process itself, with real processes and a real Postgres (ADR-051). The CRM and the
 * model are HTTP doubles, so none of this is live provider evidence.
 */
describe("5. provider errors", () => {
  it("retries 429 and 503 with backoff under the same approval", async () => {
    await useStack();
    const studio = await stack.startStudio();
    const request = await waitingRun(studio, "run.busy");
    stack.espo.nextPuts.push({ status: 429 }, { status: 503 });
    await studio.asReviewer(`/approvals/${request.approvalId}/resolve`, { decision: "approved", expectedFingerprint: request.payloadDigest });
    const worker = await stack.startWorker("worker.a");
    await stack.reaches("run.busy", "COMPLETED");
    expect(await stack.settled("run.busy", "done")).toMatchObject({ retryCount: 2, attempt: 3 });
    expect(stack.espo).toMatchObject({ puts: 3, applied: 1 });
    const delays = worker.events("job_settled").filter((event) => event.state === "retry").map((event) => event.delay_ms as number);
    expect(delays[0]).toBeGreaterThanOrEqual(80);
    expect(delays[1]).toBeGreaterThan(delays[0]!);
    expect(count(await stack.audit("run.busy"), "approval.requested")).toBe(1);
  });

  it("stops after the retry limit and parks the job", async () => {
    await useStack();
    const studio = await stack.startStudio();
    const request = await waitingRun(studio, "run.down");
    stack.espo.nextPuts.push(...Array.from({ length: 20 }, () => ({ status: 429 })));
    await studio.asReviewer(`/approvals/${request.approvalId}/resolve`, { decision: "approved", expectedFingerprint: request.payloadDigest });
    await stack.startWorker("worker.a", { AAO_WORKER_MAX_RETRIES: "2" });
    expect(await stack.settled("run.down", "parked")).toMatchObject({ retryCount: 2, lastErrorCode: "RATE_LIMITED" });
    expect(stack.espo).toMatchObject({ puts: 3, applied: 0 });
  });

  it("parks a final refusal at once, keeps the approved payload, and lets a person retry it", async () => {
    await useStack();
    const studio = await stack.startStudio();
    const request = await waitingRun(studio, "run.refused");
    stack.espo.nextPuts.push({ status: 400 });
    await studio.asReviewer(`/approvals/${request.approvalId}/edit-and-approve`, { expectedFingerprint: request.payloadDigest, reason: "They invested.", changes: [{ path: "arguments.newType", value: "Investor" }] });
    await stack.startWorker("worker.a");
    const parked = await stack.settled("run.refused", "parked");
    expect(parked).toMatchObject({ retryCount: 0, lastErrorCode: "PROVIDER_REJECTED" });
    expect(stack.espo).toMatchObject({ puts: 1, applied: 0 });

    const detail = await studio.get("/runs/run.refused");
    expect(detail.summary.status).toBe("FAILED");
    expect(detail.execution).toMatchObject({ state: "parked", workerId: "worker.a", attempt: 1, lastErrorCode: parked.lastErrorCode });
    expect(detail.outbox[0]).toMatchObject({ status: "approved", evidence: "verified", approved: { arguments: { newType: "Investor" } } });
    expect((await studio.get("/overview")).execution).toMatchObject([{ runId: "run.refused", state: "parked" }]);
    expect((await stack.audit("run.refused")).find((event) => event.type === "run.execution.parked")?.payload).toMatchObject({ code: parked.lastErrorCode });

    expect((await studio.asRequester("/runs/run.refused/retry-external")).body).toMatchObject({ status: "QUEUED" });
    await stack.reaches("run.refused", "COMPLETED");
    expect(stack.espo).toMatchObject({ puts: 2, applied: 1, account: { type: "Investor" } });
    expect(count(await stack.audit("run.refused"), "approval.requested")).toBe(1);
  });
});

describe("worker process", () => {
  it("finishes its work on SIGTERM, reports readiness, and leaves nothing to take over", async () => {
    await useStack();
    const studio = await stack.startStudio();
    const request = await waitingRun(studio, "run.term");
    stack.espo.nextPuts.push({ status: 200, applyFirst: true, delayMs: 700, body: "{}" });
    await studio.asReviewer(`/approvals/${request.approvalId}/resolve`, { decision: "approved", expectedFingerprint: request.payloadDigest });
    const worker = await stack.startWorker("worker.a", { AAO_WORKER_HEALTH_PORT: "0" });
    const health = `http://127.0.0.1:${String(worker.events("executing")[0]!.health_port)}`;
    expect((await fetch(`${health}/livez`)).status).toBe(200);
    expect(await (await fetch(`${health}/readyz`)).json()).toMatchObject({ status: "ready" });
    await until("the write to land", () => stack.espo.applied === 1);
    worker.signal("SIGTERM");
    // The signal arrives when the operating system delivers it. From then on the worker must not call itself ready.
    await until("the signal to arrive", () => worker.events("shutting_down").length === 1);
    expect((await fetch(`${health}/readyz`)).status).toBe(503);
    expect(await worker.exited).toBe(0);
    expect(worker.events("jobs_stopped")[0]).toMatchObject({ released: 0 });
    expect(await stack.status("run.term")).toBe("COMPLETED");
    expect(await stack.job("run.term")).toMatchObject({ state: "done", attempt: 1 });
  });

  it("gives work back when the shutdown time runs out, so another worker need not wait for the lease", async () => {
    await useStack();
    const studio = await stack.startStudio();
    const request = await waitingRun(studio, "run.release");
    stack.espo.nextPuts.push({ status: 200, applyFirst: true, delayMs: 60_000 });
    await studio.asReviewer(`/approvals/${request.approvalId}/resolve`, { decision: "approved", expectedFingerprint: request.payloadDigest });
    const worker = await stack.startWorker("worker.a", { AAO_WORKER_SHUTDOWN_MS: "200" });
    await until("the write to land", () => stack.espo.applied === 1);
    worker.signal("SIGTERM");
    expect(await worker.exited).toBe(0);
    expect(worker.events("jobs_stopped")[0]).toMatchObject({ released: 1 });
    // The default lease is 30 seconds. The job must not wait for it.
    const began = Date.now();
    await stack.startWorker("worker.b");
    await stack.reaches("run.release", "COMPLETED");
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(stack.espo).toMatchObject({ puts: 1, applied: 1 });
  });
});
