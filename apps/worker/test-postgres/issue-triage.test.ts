import { afterEach, describe, expect, it } from "vitest";
import { startStack, until, type Stack } from "./harness.js";

/**
 * The issue-triage Workflow with real worker processes and a real Postgres
 * (ADR-051). GitHub has no version check and no idempotency key, so only the
 * marker in the comment can prove a write. GitHub and the model are HTTP
 * doubles. None of this is live provider evidence.
 */
const RUN = "run.triage";
const COMMENT = "POST comments";
const SHORT_LEASE = { AAO_WORKER_LEASE_MS: "1000", AAO_WORKER_HEARTBEAT_MS: "200" };
let stack: Stack;
afterEach(() => stack.stop());

/** Brings a Run to its approved state with no worker running, so each test decides what the next worker meets. */
async function approved(changes?: { path: string; value: unknown }[]) {
  stack = await startStack(1, "issue-triage");
  const studio = await stack.startStudio();
  const setup = await stack.startWorker("worker.setup");
  expect((await studio.asRequester("/workflows/issue-triage-auto-resume/runs", { runId: RUN, input: { owner: "acme", repo: "widgets", issueNumber: 7 } })).body).toMatchObject({ status: "QUEUED" });
  const { approvalId, payloadDigest } = await stack.request(RUN);
  await stack.settled(RUN, "done");
  await setup.kill();
  const decided = changes
    ? await studio.asReviewer(`/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint: payloadDigest, reason: "Better.", changes })
    : await studio.asReviewer(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint: payloadDigest });
  expect(decided.status).toBe(200);
  return studio;
}
const comments = () => stack.github.state.comments;

describe("a worker dies while the comment is sent", () => {
  it("the comment arrived: the next worker finds the marker and sends nothing", async () => {
    await approved([{ path: "arguments.priority", value: "p0" }, { path: "arguments.labels", value: ["bug", "security"] }, { path: "arguments.commentBody", value: "Thanks. **We are on it.**" }]);
    stack.github.fail(COMMENT, { apply: true, delayMs: 60_000 });
    const lost = await stack.startWorker("worker.a", SHORT_LEASE);
    await until("the comment to land", () => comments().length === 1);
    await lost.kill();

    await stack.startWorker("worker.b", SHORT_LEASE);
    await stack.reaches(RUN, "COMPLETED");
    expect(await stack.settled(RUN, "done")).toMatchObject({ workerId: "worker.b", reclaimedFromWorkerId: "worker.a", attempt: 2 });
    expect(stack.github.count(COMMENT)).toBe(1);
    expect(comments()[0]!.body).toMatch(/^Thanks\. \*\*We are on it\.\*\*\n\n<!-- aao-triage:[a-f0-9]{64} -->$/);
    expect(stack.github.issue().labels).toEqual(["triage", "priority:p0", "bug", "security"]);
    expect((await stack.audit(RUN)).map((event) => event.type)).toContain("run.execution.reclaimed");
  });

  it("the comment did not arrive: no worker sends it again, and a person can", async () => {
    const studio = await approved();
    stack.github.fail(COMMENT, { delayMs: 60_000 });
    const lost = await stack.startWorker("worker.a", SHORT_LEASE);
    await until("the request to leave", () => stack.github.count(COMMENT) === 1);
    await lost.kill();

    await stack.startWorker("worker.b", SHORT_LEASE);
    expect(await stack.settled(RUN, "parked")).toMatchObject({ lastErrorCode: "DURABILITY_RETRY_UNPROTECTED" });
    expect(stack.github.count(COMMENT)).toBe(1);
    expect(comments()).toEqual([]);

    expect((await studio.asRequester(`/runs/${RUN}/retry-external`)).body).toMatchObject({ status: "QUEUED" });
    await stack.reaches(RUN, "COMPLETED");
    expect(comments()).toHaveLength(1);
    expect((await stack.audit(RUN)).filter((event) => event.type === "approval.requested")).toHaveLength(1);
  });
});

describe("GitHub refuses or fails", () => {
  it("waits as long as Retry-After says, although the worker's own delay is shorter", async () => {
    await approved();
    stack.github.fail(COMMENT, { status: 429, headers: { "retry-after": "2" } });
    const worker = await stack.startWorker("worker.a");
    await stack.reaches(RUN, "COMPLETED");
    expect(worker.events("job_settled").filter((event) => event.state === "retry")).toMatchObject([{ delay_ms: 2_000 }]);
    expect(comments()).toHaveLength(1);
  });

  it("parks a wait of an hour, instead of a silent pause", async () => {
    await approved();
    stack.github.fail(COMMENT, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1_000) + 3_600) } });
    await stack.startWorker("worker.a");
    expect(await stack.settled(RUN, "parked")).toMatchObject({ lastErrorCode: "RATE_LIMITED", retryCount: 0 });
  });

  it("retries 503 before the comment by itself, but not 503 of the comment", async () => {
    await approved();
    stack.github.fail("POST issue-labels", { status: 503 });
    stack.github.fail(COMMENT, { status: 503 });
    await stack.startWorker("worker.a");
    expect(await stack.settled(RUN, "parked")).toMatchObject({ lastErrorCode: "DURABILITY_RETRY_UNPROTECTED" });
    expect(stack.github.count("POST issue-labels")).toBe(2);
    expect(stack.github.count(COMMENT)).toBe(1);
  });

  it("parks 401 at once", async () => {
    await approved();
    stack.github.fail("GET comments", { status: 401 });
    await stack.startWorker("worker.a");
    expect(await stack.settled(RUN, "parked")).toMatchObject({ lastErrorCode: "PROVIDER_UNAUTHORIZED", retryCount: 0 });
    expect(comments()).toEqual([]);
  });
});
