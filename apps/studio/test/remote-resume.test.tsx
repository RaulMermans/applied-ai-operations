// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioOutbox, StudioRunDetail, StudioWorkspace } from "../src/api";
import { ApprovalsPage } from "../src/pages/ApprovalsPage";
import { RunDetailPage } from "../src/pages/RunDetailPage";
import { approval, failure, runDetail, stubFetch } from "./support";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const artifact = (name: string, content: string) => ({ name, contentType: "text/plain", content, byteSize: content.length, sha256: "b".repeat(64), producer: { nodeId: "validate", step: 6, attempt: 1, revision: 6, recordedAt: "2026-01-01T00:00:01.000Z" } });
const workspaceWith = (findings: string): StudioWorkspace => ({ artifacts: [artifact("brief.md", "# Case brief: Northwind"), artifact("findings.json", findings), { ...artifact("proposed-crm-update.json", '{"operation":"update"}'), isProposal: true }], withheld: [] });
const outbox = (over: Partial<StudioOutbox> = {}): StudioOutbox => ({ approvalId: "approval.1", status: "approved", proposed: {}, approved: {}, changes: [], editable: [], fields: [], evidence: "verified", decidedBy: "reviewer", decidedAt: "T1", autoResume: true, retries: [], ...over });
const durable = (over: object = {}) => ({ checkpoint: { checkpointId: "c", sequence: 9, createdAt: "T" }, ...over }) as StudioRunDetail["durable"];
const action = (outcome: { status: string; reasonCode?: string }) => durable({ externalActions: [{ toolExecutionId: "t1", operation: "update", target: { resourceId: "acc001" }, approvalId: "approval.1", outcome }] });
const failed = (outcome: { status: string; reasonCode?: string }, over: Partial<StudioOutbox> = {}) => runDetail({ summary: { ...runDetail().summary, status: "FAILED" }, durable: action(outcome), outbox: [outbox(over)] });
const show = async (detail: StudioRunDetail, canExecute = true, routes = {}) => {
  const calls = stubFetch({ "GET /runs/run.1": detail, ...routes });
  const view = render(<RunDetailPage runId="run.1" canExecute={canExecute} refreshKey={0} />);
  await screen.findByText("Execution summary");
  return { ...view, calls };
};
const RETRY = "POST /runs/run.1/retry-external";
const row = (region: HTMLElement, name: string) => within(region).getByText(name, { selector: "th" }).nextElementSibling!.textContent;

describe("findings", () => {
  it("shows findings as rows, the brief open, and the proposal file only as a collapsed raw payload", async () => {
    await show(runDetail({ workspace: workspaceWith(JSON.stringify({ proposedType: "Partner", insufficientEvidence: false, groundedFieldNames: ["description", "industry"], rationale: "Signed." })), outbox: [outbox()] }));
    const findings = screen.getByRole("region", { name: "Findings" });
    expect([row(findings, "Proposed type"), row(findings, "Insufficient evidence"), row(findings, "Rationale")]).toEqual(["Partner", "No", "Signed."]);
    expect(within(findings).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["description", "industry"]);
    const open = (summary: string) => screen.getByText(summary).closest("details")!.open;
    expect([open("brief.md"), open("Raw findings.json"), open("Raw payload")]).toEqual([true, false, false]);
    expect(screen.queryByText("proposed-crm-update.json")).toBeNull();
  });

  it("keeps the proposal file visible when nothing else shows the proposal", async () => {
    await show(runDetail({ workspace: workspaceWith("{}"), outbox: [] }));
    expect(screen.getByText("proposed-crm-update.json")).toBeTruthy();
    expect(screen.queryByText("Raw payload")).toBeNull();
  });

  it("renders hostile findings as inert text", async () => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
    const { container } = await show(runDetail({ workspace: workspaceWith(JSON.stringify({ [hostile]: hostile, link: "javascript:alert(1)", list: [hostile], nested: { a: hostile }, __proto__x: 1 })), outbox: [outbox()] }));
    expect(screen.getByRole("region", { name: "Findings" }).textContent).toContain(hostile);
    expect(container.querySelector("img, script, a[href^='javascript']")).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it.each(["not json", "[1,2]", "null", "{}", JSON.stringify(Object.fromEntries(Array.from({ length: 41 }, (_, index) => [`k${index}`, 1])))])("falls back to plain text for %.12s", async (content) => {
    await show(runDetail({ workspace: workspaceWith(content), outbox: [] }));
    expect(screen.queryByRole("region", { name: "Findings" })).toBeNull();
    expect(screen.getByText("findings.json").closest("details")!.textContent).toContain(content);
  });
});

describe("decision and resume attribution", () => {
  it("names the approver, the channel, and the automatic resumer separately", async () => {
    await show(runDetail({ outbox: [outbox({ channel: "remote-link", resumed: { trigger: "approval", by: "aao.auto-resume", at: "T2" }, retries: [{ retry: 1, by: "analyst", at: "T3", basis: "verified_applied" }] })] }));
    const panel = screen.getByRole("region", { name: "Outbox proposal" });
    expect(row(panel, "Decided by")).toBe("reviewer · T1");
    expect(row(panel, "Decided in")).toBe("Remote link");
    expect(row(panel, "Resume")).toBe("Automatically by aao.auto-resume at T2");
    expect(row(panel, "Retry 1")).toMatch(/By analyst at T3: .*nothing was sent again/);
  });

  it("says approved but not resumed when the process stopped in between", async () => {
    await show(runDetail({ summary: { ...runDetail().summary, status: "WAITING_FOR_APPROVAL" }, durable: durable({ wait: { approvalId: "approval.1", requestFingerprint: "f" } }), outbox: [outbox()] }));
    expect(screen.getByText(/Approved, not resumed\. The requester can resume it\. Nothing has been sent yet/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Resume" }).disabled).toBe(false);
  });
});

describe("retry of an approved write", () => {
  it("offers a retry of the same payload after a refusal", async () => {
    const { calls } = await show(failed({ status: "provider_rejected", reasonCode: "RATE_LIMITED" }), true, { [RETRY]: { status: "COMPLETED", failureCode: null } });
    expect(screen.getByText(/provider refused it \(RATE_LIMITED\).*same approved payload and needs no new approval/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry approved write" }));
    await waitFor(() => expect(calls.filter((call) => call.key === RETRY)).toHaveLength(1));
  });

  it("explains the read-first check for an unknown result, and shows the server's refusal", async () => {
    await show(failed({ status: "unknown" }), true, { [RETRY]: () => failure(409, "DURABILITY_RETRY_OUTCOME_UNKNOWN", "AAO could not prove whether the earlier write took effect.") });
    expect(screen.getByText(/Retry reads the record first/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry approved write" }));
    expect(await screen.findByText(/could not prove whether the earlier write took effect/)).toBeTruthy();
  });

  it("offers the retry for a Run that a crash left running, once its job is parked", async () => {
    const base = failed({ status: "provider_rejected", reasonCode: "VERIFIED_NOT_APPLIED" });
    const job = { kind: "resume", state: "parked", attempt: 2, retryCount: 0, workerId: null, reclaimedFromWorkerId: "worker.a", lastErrorCode: "DURABILITY_RETRY_UNPROTECTED", availableAt: "T3" };
    const running = (state: string) => ({ ...base, summary: { ...base.summary, status: "RUNNING" }, execution: { ...job, state }, ...(state === "parked" ? { condition: "interrupted_write" } : {}) }) as unknown as typeof base;
    await show(running("parked"));
    expect(screen.getByText(/A crash interrupted this write.*Retry reads the record first/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Retry approved write" }).disabled).toBe(false);
    cleanup();
    await show(running("leased"));
    expect(screen.queryByRole("button", { name: "Retry approved write" })).toBeNull();
  });

  it("offers no retry when the record changed, for a rejection, or to a viewer", async () => {
    await show(failed({ status: "provider_rejected", reasonCode: "PRECONDITION_FAILED" }));
    expect(screen.getByText(/The record changed after the proposal was made/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry approved write" })).toBeNull();
    cleanup();
    await show(failed({ status: "not_attempted" }, { status: "rejected" }));
    expect(screen.queryByRole("button", { name: "Retry approved write" })).toBeNull();
    cleanup();
    await show(failed({ status: "unknown" }), false);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Retry approved write" }).disabled).toBe(true);
  });
});

describe("remote request on the approval page", () => {
  const pending = (over: Partial<StudioOutbox> = {}) => outbox({ status: "pending", evidence: "pending", remote: { status: "failed", reviewerId: "manager", attemptedAt: "T1", expiresAt: "T9" }, ...over });
  const RESOLVE = "POST /approvals/approval.1/resolve";
  it("shows delivery state, and lets only the requester send new links", async () => {
    let remote = pending();
    const calls = stubFetch({ "GET /approvals": { approvals: [approval()] }, "GET /approvals/approval.1": () => ({ approval: approval({ outbox: remote }) }), "POST /approvals/approval.1/request-remote": () => { remote = pending({ remote: { ...remote.remote!, status: "sent" } }); return { status: "sent" }; } });
    render(<ApprovalsPage selectedId="approval.1" canReview={false} canExecute sessionId="analyst" />);
    expect(await screen.findByText(/Delivery to manager failed/)).toBeTruthy();
    expect(screen.getByText(/continues as soon as the change is approved/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send new links" }));
    expect(await screen.findByText(/Sent to manager at T1\. Links expire at T9/)).toBeTruthy();
    expect(calls.filter((call) => call.key.startsWith("POST"))).toHaveLength(1);
    cleanup();
    render(<ApprovalsPage selectedId="approval.1" canReview sessionId="manager" />);
    await screen.findByText(/Sent to manager/);
    expect(screen.queryByRole("button", { name: "Send new links" })).toBeNull();
  });

  it.each([["COMPLETED", /continued automatically and the change was applied/], ["FAILED", /change is not confirmed.*approval stays valid/]])("reports an automatic resume that ended %s", async (status, text) => {
    stubFetch({ "GET /approvals": { approvals: [approval()] }, "GET /approvals/approval.1": { approval: approval({ outbox: pending() }) }, [RESOLVE]: { status: "approved", resolvedBy: { id: "manager" }, resumed: { status, failureCode: null } } });
    render(<ApprovalsPage selectedId="approval.1" canReview sessionId="manager" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
