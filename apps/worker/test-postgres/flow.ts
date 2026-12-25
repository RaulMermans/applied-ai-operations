import { afterEach, expect } from "vitest";
import { startStack, type Stack } from "./harness.js";

export const AUTO = "account-qualification-auto-resume";
/** Short leases, so a takeover happens within the test. */
export const SHORT_LEASE = { AAO_WORKER_LEASE_MS: "1000", AAO_WORKER_HEARTBEAT_MS: "200" };
/** Every Audit event of one approved Run, in order: two reads, the decision, the resume, and the one write. */
export const COMPLETE_AUDIT = ["tool.access.allowed", "tool.access.allowed", "approval.requested", "approval.resolved", "run.resumed", "tool.access.allowed"];

export let stack: Stack;
export const useStack = async (accounts?: number) => { stack = await startStack(accounts); };
afterEach(() => stack.stop());

export type Studio = Awaited<ReturnType<Stack["startStudio"]>>;
export const start = async (studio: Studio, runId: string, accountId = "acc001") => {
  expect((await studio.asRequester(`/workflows/${AUTO}/runs`, { runId, input: { accountId } })).body).toMatchObject({ status: "QUEUED", failureCode: null });
};
/** Brings a Run to its Approval with one worker, then stops that worker. */
export const waitingRun = async (studio: Studio, runId: string) => {
  const worker = await stack.startWorker("worker.setup");
  await start(studio, runId);
  const request = await stack.request(runId);
  await stack.settled(runId, "done");
  await worker.kill();
  return request;
};
export const count = (events: readonly { type: string }[], type: string) => events.filter((event) => event.type === type).length;
