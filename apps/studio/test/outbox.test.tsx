// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioOutbox, StudioWorkspace } from "../src/api";
import { ApprovalsPage } from "../src/pages/ApprovalsPage";
import { RunDetailPage } from "../src/pages/RunDetailPage";
import { approval, failure, runDetail, stubFetch, type Routes } from "./support";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const HOSTILE = '# Brief\n<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\n[link](javascript:alert(1))';
const workspace: StudioWorkspace = {
  artifacts: [{ name: "brief.md", contentType: "text/markdown", content: HOSTILE, byteSize: 120, sha256: "b".repeat(64), producer: { nodeId: "lookup", step: 2, attempt: 1, revision: 3, recordedAt: "2026-01-01T00:00:01.000Z" } }],
  withheld: [{ code: "WORKSPACE_ARTIFACT_NAME_INVALID", count: 1 }],
};
const pending: StudioOutbox = {
  approvalId: "approval.1", status: "pending", proposed: { arguments: { tier: "A" } }, changes: [], evidence: "pending",
  editable: [{ path: "arguments.tier", value: "A", allowedValues: ["A", "B", "C"] }],
  fields: [{ path: "arguments.tier", type: "choice", proposed: "A" }],
};
const decided: StudioOutbox = {
  ...pending, status: "approved", editable: [], approved: { arguments: { tier: "C" } }, changes: [{ path: "arguments.tier", proposed: "A", approved: "C" }],
  reason: "Contract says C", decidedBy: "reviewer", decidedAt: "2026-01-01T00:05:00.000Z", evidence: "verified",
};
const EDIT = "POST /approvals/approval.1/edit-and-approve";
const RESOLVE = "POST /approvals/approval.1/resolve";
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const open = async (routes: Routes = {}, sessionId = "reviewer") => {
  const calls = stubFetch({ "GET /approvals": { approvals: [approval()] }, "GET /approvals/approval.1": { approval: approval({ outbox: pending, workspace }) }, ...routes });
  const view = render(<ApprovalsPage selectedId="approval.1" canReview sessionId={sessionId} />);
  await screen.findByRole("button", { name: "Approve" });
  return { ...view, calls };
};
const editTier = (value: string) => {
  fireEvent.click(button("Edit proposal"));
  fireEvent.change(screen.getByLabelText("arguments.tier"), { target: { value: JSON.stringify(value) } });
};
const giveReason = (text: string) => fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: text } });
const describedBy = (name: string) => document.getElementById(button(name).getAttribute("aria-describedby")!)?.textContent;

describe("case workspace viewer", () => {
  it("shows provenance and renders hostile agent text as inert text", async () => {
    stubFetch({ "GET /runs/run.1": runDetail({ workspace, outbox: [decided] }) });
    const { container } = render(<RunDetailPage runId="run.1" canExecute={false} refreshKey={0} />);
    const panel = within(await screen.findByRole("region", { name: "Case workspace" }));
    expect(panel.getByText(/lookup · step 2 · attempt 1 · revision 3/)).toBeTruthy();
    expect(panel.getByText(/1 withheld: WORKSPACE_ARTIFACT_NAME_INVALID/)).toBeTruthy();
    expect([...container.querySelectorAll("pre")].some((item) => item.textContent === HOSTILE)).toBe(true);
    expect(container.querySelector("img, script, a[href^='javascript']")).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it("shows the final approved change and whether its evidence holds", async () => {
    stubFetch({ "GET /runs/run.1": runDetail({ outbox: [{ ...decided, evidence: "mismatch" }] }) });
    render(<RunDetailPage runId="run.1" canExecute={false} refreshKey={0} />);
    const panel = within(await screen.findByRole("region", { name: "Outbox proposal" }));
    expect(within(panel.getByRole("table", { name: "Approved changes" })).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["arguments.tier", "A", "C"]);
    expect(panel.getByText("Contract says C")).toBeTruthy();
    expect(panel.getByText(/does not match the audit chain/)).toBeTruthy();
  });

  it("adds nothing to a Run without a workspace", async () => {
    stubFetch({ "GET /runs/run.1": runDetail({ workspace: null, outbox: [] }) });
    render(<RunDetailPage runId="run.1" canExecute={false} refreshKey={0} />);
    await screen.findByText("Execution summary");
    expect(screen.queryByRole("region", { name: "Case workspace" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Outbox proposal" })).toBeNull();
  });
});

describe("outbox decision", () => {
  it("previews the exact change and sends only that change", async () => {
    let done = false;
    const { calls } = await open({
      "GET /approvals/approval.1": () => ({ approval: done ? approval({ status: "approved", resolutionEnabled: false, outbox: decided }) : approval({ outbox: pending }) }),
      [EDIT]: () => { done = true; return { status: "approved", resolvedBy: { id: "reviewer" } }; },
    });
    fireEvent.click(button("Edit proposal"));
    expect(button("Approve with edits").disabled).toBe(true);
    expect(describedBy("Approve with edits")).toMatch(/Change at least one field/);
    fireEvent.change(screen.getByLabelText("arguments.tier"), { target: { value: '"C"' } });
    expect(within(screen.getByRole("table", { name: "Changes to approve" })).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["arguments.tier", "A", "C"]);
    expect(describedBy("Approve with edits")).toMatch(/Give a reason/);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    giveReason(" Contract says C ");
    fireEvent.click(button("Approve with edits"));
    expect(await screen.findByText(/approved with edits by reviewer/)).toBeTruthy();
    const sent = calls.filter((call) => call.key.startsWith("POST"));
    expect(sent.map((call) => [call.key, JSON.parse(String(call.init!.body))])).toEqual([[EDIT, { expectedFingerprint: "f".repeat(64), changes: [{ path: "arguments.tier", value: "C" }], reason: "Contract says C" }]]);
    expect(screen.getByRole("table", { name: "Approved changes" })).toBeTruthy();
  });

  it("discarding edits returns to approving the original", async () => {
    const { calls } = await open({ [RESOLVE]: { status: "approved" } });
    editTier("C");
    fireEvent.click(button("Discard edits"));
    fireEvent.click(button("Approve"));
    await waitFor(() => expect(calls.some((call) => call.key === RESOLVE)).toBe(true));
    expect(JSON.parse(String(calls.find((call) => call.key === RESOLVE)!.init!.body))).toEqual({ decision: "approved", expectedFingerprint: "f".repeat(64) });
  });

  it("requires a reason to reject and sends it", async () => {
    const { calls } = await open({ [RESOLVE]: { status: "rejected" } });
    expect(button("Reject").disabled).toBe(true);
    expect(describedBy("Reject")).toMatch(/Give a reason to reject/);
    giveReason("Wrong account");
    fireEvent.click(button("Reject"));
    await waitFor(() => expect(calls.some((call) => call.key === RESOLVE)).toBe(true));
    expect(JSON.parse(String(calls.find((call) => call.key === RESOLVE)!.init!.body))).toMatchObject({ decision: "rejected", reason: "Wrong account" });
  });

  it("keeps the draft and the pending state when the server refuses", async () => {
    await open({ [EDIT]: () => failure(422, "APPROVAL_EDIT_NOT_ALLOWED", "That field is locked for this proposal.") });
    editTier("B");
    giveReason("Try B");
    fireEvent.click(button("Approve with edits"));
    expect(await screen.findByText("That field is locked for this proposal.")).toBeTruthy();
    expect(screen.queryByText(/approved with edits/)).toBeNull();
    expect(screen.getByText("pending")).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>("arguments.tier").value).toBe('"B"');
    expect(button("Approve with edits").disabled).toBe(false);
  });

  it("never carries a draft over to another Approval", async () => {
    const { rerender } = await open({ "GET /approvals/approval.2": { approval: approval({ approvalId: "approval.2", outbox: { ...pending, approvalId: "approval.2" } }) } });
    editTier("C");
    giveReason("For approval 1 only");
    rerender(<ApprovalsPage selectedId="approval.2" canReview sessionId="reviewer" />);
    await screen.findByRole("button", { name: "Approve" });
    expect(screen.queryByRole("table", { name: "Changes to approve" })).toBeNull();
    expect(screen.getByLabelText<HTMLTextAreaElement>(/Reason/).value).toBe("");
  });

  it("gives the requester no way to edit or decide", async () => {
    await open({}, "analyst");
    for (const name of ["Approve", "Edit proposal", "Reject"]) {
      expect(button(name).disabled).toBe(true);
      expect(describedBy(name)).toMatch(/Self-approval is not permitted/);
    }
  });
});
