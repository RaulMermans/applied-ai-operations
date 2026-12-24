// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NodeInspector } from "../src/NodeInspector";
import { RunDetailPage } from "../src/pages/RunDetailPage";
import type { StudioRunDetail } from "../src/api";
import { failure, runDetail, stubFetch, workflow } from "./support";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = async (detail: StudioRunDetail, canExecute = true) => {
  const calls = stubFetch({ "GET /runs/run.1": detail, "POST /runs/run.1/resume": () => failure(409, "STUDIO_CONFLICT", "Approval is still pending") });
  const view = render(<RunDetailPage runId="run.1" canExecute={canExecute} refreshKey={0} />);
  await screen.findByRole("region", { name: "Execution summary" });
  return { ...view, calls };
};
const inspector = () => screen.getByRole("heading", { name: "Context" }).parentElement!;
const row = (scope: HTMLElement, name: string) => within(scope).getByText(name, { selector: "th" }).nextElementSibling!.textContent;

describe("RunDetailPage + NodeInspector: active Run", () => {
  it("opens on the current node with its observed evidence", async () => {
    await show(runDetail());
    expect(row(inspector(), "Name")).toBe("Lookup");
    expect(row(inspector(), "State")).toBe("Executed");
    expect(row(inspector(), "Attempts")).toBe("2");
    expect(row(inspector(), "Duration")).toBe("420 ms");
    expect(row(inspector(), "Tool")).toBe("crm.lookup@1.0.0");
    expect(within(inspector()).getByText("Provider timed out once.")).toBeTruthy();
    expect(within(inspector()).getByText("tokens PARTIAL (120 known tokens)")).toBeTruthy();
  });

  it("moves the inspector when a node is selected from the execution map", async () => {
    await show(runDetail());
    fireEvent.click(within(screen.getByRole("region", { name: "Node execution map" })).getByRole("button", { name: "write" }));
    expect(row(inspector(), "Name")).toBe("Write");
    expect(row(inspector(), "State")).toBe("Not observed");
    expect(row(inspector(), "Permissions")).toBe("external_side_effect");
    expect(row(inspector(), "Duration")).toBe("unknown");
  });

  it("shows server-worded counters, each attempt and suggested checks", async () => {
    await show(runDetail());
    expect(row(screen.getByRole("region", { name: "Execution summary" }), "Node Attempts")).toBe("2");
    const attempts = screen.getByRole("region", { name: "Node attempts" });
    expect(within(attempts).getByText("PROVIDER_TIMEOUT")).toBeTruthy();
    expect(within(attempts).getByText("Recovery replay")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Run diagnostics" })).getByText("Check provider timeouts.")).toBeTruthy();
  });
});

describe("RunDetailPage + NodeInspector: waiting Run", () => {
  const waiting = () => runDetail({
    summary: { ...runDetail().summary, status: "WAITING_FOR_APPROVAL", currentNodeId: "review" },
    durable: { requester: { id: "analyst" }, wait: { nodeId: "review", approvalId: "approval.1" }, externalActions: [] } as unknown as StudioRunDetail["durable"],
  });

  it("opens on the waitpoint and links to its Approval", async () => {
    await show(waiting());
    expect(row(inspector(), "Name")).toBe("Review");
    expect(row(inspector(), "State")).toBe("Waiting");
    expect(row(inspector(), "Reviewers")).toBe("crm_reviewer");
    expect(within(inspector()).getByText("approval approval.1")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open approval" }).getAttribute("href")).toBe("#/approvals/approval.1");
    expect(screen.getByText(/Resume is refused while the Approval is pending/)).toBeTruthy();
  });

  it("surfaces the server's refusal and leaves the Run waiting", async () => {
    const { calls } = await show(waiting());
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(await screen.findByText("Approval is still pending")).toBeTruthy();
    expect(calls.filter((call) => call.key === "POST /runs/run.1/resume")).toHaveLength(1);
    expect(row(inspector(), "State")).toBe("Waiting");
  });

  it("does not let a session without execute authority resume", async () => {
    await show(waiting(), false);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Resume" }).disabled).toBe(true);
    expect(screen.getByText(/the reviewer is not substituted/)).toBeTruthy();
  });

  it("refuses to offer a retry while an external outcome is unknown", async () => {
    const base = waiting();
    await show({ ...base, durable: { ...base.durable, externalActions: [{ toolExecutionId: "t1", operation: "update", target: { resourceId: "acct-1" }, outcome: { status: "unknown" } }] } as unknown as StudioRunDetail["durable"] });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Resume unavailable" }).disabled).toBe(true);
    expect(screen.getByText("External outcome unknown")).toBeTruthy();
  });
});

describe("RunDetailPage: missing evidence", () => {
  it("says evidence is unavailable instead of showing figures", async () => {
    await show(runDetail({ advanced: null, counters: [], nodeTokenUsage: {}, summary: { ...runDetail().summary, currentNodeId: undefined, status: "UNKNOWN", statusSource: "unavailable", traceHealth: "unavailable" } }));
    expect(screen.getByText(/No figures are shown rather than reconstructed ones/)).toBeTruthy();
    expect(row(inspector(), "State")).toBe("Evidence unavailable");
    expect(screen.queryByRole("region", { name: "Node attempts" })).toBeNull();
    expect(screen.getByText("No Trace events are available for this Run.")).toBeTruthy();
  });

  it("withholds a corrupt Trace", async () => {
    await show(runDetail({ advanced: null, summary: { ...runDetail().summary, traceHealth: "corrupt" } }));
    expect(screen.getByText("Trace events are withheld because Trace integrity is corrupt.")).toBeTruthy();
  });

  it("shows a load failure and recovers on refresh", async () => {
    let attempt = 0;
    stubFetch({ "GET /runs/run.1": () => (attempt++ === 0 ? failure(404, "INSPECTION_NOT_FOUND", "Run was not found") : runDetail()) });
    const { rerender } = render(<RunDetailPage runId="run.1" canExecute refreshKey={0} />);
    expect(await screen.findByText("Run was not found")).toBeTruthy();
    rerender(<RunDetailPage runId="run.1" canExecute refreshKey={1} />);
    await waitFor(() => expect(screen.queryByText("Run was not found")).toBeNull());
    expect(await screen.findByRole("region", { name: "Execution summary" })).toBeTruthy();
  });
});

describe("NodeInspector", () => {
  it("prompts for a selection, and shows no execution claims in architecture mode", () => {
    const { rerender } = render(<NodeInspector workflow={workflow} mode="execution" />);
    expect(screen.getByText(/Select a node on the compiled graph/)).toBeTruthy();
    rerender(<NodeInspector workflow={workflow} node={workflow.nodes[0]} mode="architecture" />);
    expect(screen.queryByText("State", { selector: "th" })).toBeNull();
    rerender(<NodeInspector workflow={workflow} node={workflow.nodes[2]} mode="execution" overlay={{ unresolved: true }} />);
    expect(row(document.body, "State")).toBe("Unresolved");
  });
});
