// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalsPage } from "../src/pages/ApprovalsPage";
import { approval, failure, stubFetch, type Routes } from "./support";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const RESOLVE = "POST /approvals/approval.1/resolve";
const open = async (routes: Routes = {}, props: { canReview?: boolean; sessionId?: string } = {}) => {
  const calls = stubFetch({ "GET /approvals": { approvals: [approval()] }, "GET /approvals/approval.1": { approval: approval() }, ...routes });
  const view = render(<ApprovalsPage selectedId="approval.1" canReview={props.canReview ?? true} sessionId={props.sessionId ?? "reviewer"} />);
  await screen.findByRole("button", { name: "Approve" });
  return { ...view, calls };
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const expectBlocked = (reason: RegExp) => {
  for (const name of ["Approve", "Reject"]) {
    expect(button(name).disabled).toBe(true);
    const described = document.getElementById(button(name).getAttribute("aria-describedby")!);
    expect(described?.textContent).toMatch(reason);
  }
};

describe("ApprovalsPage", () => {
  it("shows the exact pending change with both decisions available to an eligible reviewer", async () => {
    await open();
    expect(screen.getByText("Update account tier")).toBeTruthy();
    expect(screen.getByText("Account/acct-1")).toBeTruthy();
    expect(screen.getByText(/"tier": "B"/)).toBeTruthy();
    expect(screen.getByText(/"tier": "A"/)).toBeTruthy();
    for (const name of ["Approve", "Reject"]) {
      expect(button(name).disabled).toBe(false);
      expect(button(name).getAttribute("aria-describedby")).toBeNull();
    }
  });

  it.each([["Approve", "approved"], ["Reject", "rejected"]] as const)("%s sends the decision bound to the reviewed fingerprint", async (name, decision) => {
    let resolved = false;
    const current = () => (resolved ? approval({ status: decision, resolutionEnabled: false, resolvedBy: { id: "reviewer" } }) : approval());
    const { calls } = await open({
      "GET /approvals": () => ({ approvals: [current()] }),
      "GET /approvals/approval.1": () => ({ approval: current() }),
      [RESOLVE]: () => { resolved = true; return { status: decision, resolvedBy: { id: "reviewer" } }; },
    });
    fireEvent.click(button(name));
    expect(await screen.findByText(new RegExp(`${decision} by reviewer.*not yet an executed external effect`))).toBeTruthy();
    const sent = calls.filter((call) => call.key === RESOLVE);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]!.init!.body))).toEqual({ decision, expectedFingerprint: "f".repeat(64) });
    expectBlocked(new RegExp(`already ${decision}`));
  });

  it("blocks self-approval with an inline reason, even for a reviewer session", async () => {
    const { calls } = await open({}, { sessionId: "analyst" });
    expectBlocked(/Self-approval is not permitted/);
    fireEvent.click(button("Approve"));
    expect(calls.some((call) => call.key === RESOLVE)).toBe(false);
  });

  it("explains that the reviewer role is required", async () => {
    await open({}, { canReview: false });
    expectBlocked(/Reviewer role required/);
  });

  it("shows the server's block reason when the exact subject is unavailable", async () => {
    await open({ "GET /approvals/approval.1": { approval: approval({ subjectAvailable: false, subject: undefined, resolutionEnabled: false, resolutionBlockReason: "Exact subject is unavailable." }) } });
    expectBlocked(/Exact subject is unavailable/);
  });

  it("shows a server denial and keeps the Approval pending", async () => {
    await open({ [RESOLVE]: () => failure(403, "STUDIO_FORBIDDEN", "Self-approval is refused by the host") });
    fireEvent.click(button("Approve"));
    expect(await screen.findByText("Self-approval is refused by the host")).toBeTruthy();
    expect(screen.queryByText(/approved by/)).toBeNull();
    expect(screen.getByText("pending")).toBeTruthy();
  });

  it("never leaves another Approval's buttons on screen when the next one fails to load", async () => {
    const { rerender } = await open({ "GET /approvals/approval.2": () => failure(404, "INSPECTION_NOT_FOUND", "Approval was not found") });
    rerender(<ApprovalsPage selectedId="approval.2" canReview sessionId="reviewer" />);
    expect(await screen.findByText("Approval was not found")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("distinguishes an empty inbox from an unavailable one", async () => {
    stubFetch({ "GET /approvals": { approvals: [] } });
    render(<ApprovalsPage canReview />);
    expect(await screen.findByText("No Approval records in this project.")).toBeTruthy();
    cleanup();
    stubFetch({ "GET /approvals": () => failure(503, "INSPECTION_SOURCE_UNAVAILABLE", "Approval source is offline") });
    render(<ApprovalsPage canReview />);
    await waitFor(() => expect(screen.getByText("Approval source is offline")).toBeTruthy());
    expect(screen.queryByText("No Approval records in this project.")).toBeNull();
  });
});
