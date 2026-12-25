// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioExecution, StudioOverview, StudioRunDetail } from "../src/api";
import { describeExecution } from "../src/Execution";
import { OverviewPage } from "../src/pages/OverviewPage";
import { RunDetailPage } from "../src/pages/RunDetailPage";
import { project, runDetail, stubFetch } from "./support";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const job = (over: Partial<StudioExecution> = {}): StudioExecution => ({ runId: "run.1", workflowId: "demo.flow", kind: "resume", state: "queued", attempt: 0, retryCount: 0, leaseEpoch: 0, availableAt: "2026-01-01T00:00:05.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...over });
const show = async (over: Partial<StudioRunDetail>) => {
  stubFetch({ "GET /runs/run.1": runDetail(over) });
  render(<RunDetailPage runId="run.1" canExecute refreshKey={0} />);
  await screen.findByText("Execution summary");
};
const waiting = { summary: { ...runDetail().summary, status: "WAITING_FOR_APPROVAL" } };

describe("worker status of a Run", () => {
  it("shows an approved Run as queued for resume and offers no second resume", async () => {
    await show({ ...waiting, execution: job() });
    expect(screen.getByRole("status").textContent).toContain("queued for resume");
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.queryByText(/Approved, not resumed/)).toBeNull();
  });

  it("names the worker, the attempt, and the worker it took over from", async () => {
    await show({ execution: job({ state: "leased", workerId: "worker.b", attempt: 2, leaseEpoch: 2, reclaimedFromWorkerId: "worker.a" }) });
    expect(screen.getByRole("status").textContent).toMatch(/worker\.b is working on it \(attempt 2\)\. It took over from worker\.a/);
    expect(screen.getByText("Worker worker.b · attempt 2 · took over from worker.a")).toBeTruthy();
  });

  it("explains a scheduled retry, a lost worker, and a parked job", () => {
    expect(describeExecution(job({ retryCount: 2, lastErrorCode: "RATE_LIMITED" }))).toBe("Retry 2 is scheduled for 2026-01-01T00:00:05.000Z. Last error: RATE_LIMITED. No new approval is needed.");
    expect(describeExecution(job({ state: "lease_expired", workerId: "worker.a" }))).toContain("worker.a stopped answering");
    expect(describeExecution(job({ state: "parked", retryCount: 1, lastErrorCode: "PROVIDER_REJECTED" }))).toContain("Parked after 1 retry: PROVIDER_REJECTED");
  });

  it("keeps the ordinary controls once the job is done or parked, and without a shared backend", async () => {
    await show({ ...waiting, execution: job({ state: "parked", lastErrorCode: "X" }) });
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    cleanup();
    await show({ ...waiting, execution: null });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });
});

it("lists open and parked jobs on the overview", async () => {
  const overview: StudioOverview = { project, metrics: [], recentRuns: [], pendingApprovals: [], unresolvedExternalActions: [], execution: [job({ state: "parked", lastErrorCode: "PROVIDER_REJECTED" }), job({ runId: "run.2", kind: "start" })] };
  stubFetch({ "GET /overview": overview });
  render(<OverviewPage />);
  expect(await screen.findByText("Worker queue")).toBeTruthy();
  expect(screen.getByText(/Parked after 0 retries: PROVIDER_REJECTED/)).toBeTruthy();
  expect(screen.getByText("queued for start")).toBeTruthy();
});
