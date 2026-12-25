// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioOutbox, StudioProject } from "../src/api";
import { lineDiff } from "../src/fields";
import { ApprovalsPage } from "../src/pages/ApprovalsPage";
import { WorkflowsPage } from "../src/pages/WorkflowsPage";
import { approval, stubFetch, workflow } from "./support";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const HOSTILE = 'Thanks.\n<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\n[docs](javascript:alert(1))';
const LABELS = "arguments.labels";
const COMMENT = "arguments.commentBody";
const outbox: StudioOutbox = {
  approvalId: "approval.1", status: "pending", proposed: {}, changes: [], evidence: "pending",
  editable: [
    { path: "arguments.priority", value: "p2", allowedValues: ["p1", "p2"] },
    { path: LABELS, type: "string_list", value: ["bug", "legacy"], allowedValues: ["bug", "docs", "question"], maxItems: 2 },
    { path: COMMENT, type: "text", value: HOSTILE, format: "markdown", maxLength: 500 },
  ],
  fields: [
    { path: "arguments.priority", type: "choice", proposed: "p2" },
    { path: LABELS, type: "string_list", current: [], proposed: ["bug", "legacy"] },
    { path: COMMENT, type: "text", format: "markdown", proposed: HOSTILE },
  ],
};
const EDIT = "POST /approvals/approval.1/edit-and-approve";
const open = async () => {
  const calls = stubFetch({ "GET /approvals": { approvals: [approval()] }, "GET /approvals/approval.1": { approval: approval({ outbox }) }, [EDIT]: { status: "approved", resolvedBy: { id: "reviewer" } } });
  const view = render(<ApprovalsPage selectedId="approval.1" canReview sessionId="reviewer" />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit proposal" }));
  return { ...view, calls };
};
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const inert = (container: HTMLElement) => {
  expect(container.querySelector("img, script, a[href^='javascript']")).toBeNull();
  expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
};

describe("fields of different types", () => {
  it("shows every proposed field with its old value, and hostile Markdown only as text", async () => {
    const { container } = await open();
    const table = within(screen.getByRole("table", { name: "Proposed change" }));
    expect(table.getByText("None")).toBeTruthy();
    expect([...container.querySelectorAll("pre.fieldtext")].map((item) => item.textContent)).toEqual([HOSTILE]);
    inert(container);
  });

  it("sends only the changed fields, after showing what was added and removed", async () => {
    const { container, calls } = await open();
    fireEvent.click(box("legacy"));
    fireEvent.click(box("docs"));
    const next = `${HOSTILE}\nWe will look today.`;
    fireEvent.change(screen.getByLabelText(new RegExp(COMMENT)), { target: { value: next } });
    const diff = within(screen.getByRole("table", { name: "Changes to approve" }));
    expect(diff.getAllByRole("deletion").map((item) => item.textContent)).toEqual(["legacy"]);
    expect(diff.getAllByRole("insertion").map((item) => item.textContent)).toEqual(["docs", "+ We will look today.\n"]);
    expect(diff.queryByText("arguments.priority")).toBeNull();
    inert(container);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Wrong label" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve with edits" }));
    await screen.findByText(/approved with edits by reviewer/);
    expect(JSON.parse(String(calls.find((call) => call.key === EDIT)!.init!.body))).toEqual({
      expectedFingerprint: "f".repeat(64), reason: "Wrong label", changes: [{ path: LABELS, value: ["bug", "docs"] }, { path: COMMENT, value: next }],
    });
  });

  it("limits the number of labels and never offers one outside the set again", async () => {
    await open();
    expect(box("docs").disabled).toBe(true);
    fireEvent.click(box("legacy"));
    expect(box("legacy").disabled).toBe(true);
    expect(box("docs").disabled).toBe(false);
  });

  it("does not count another order as a change", async () => {
    await open();
    fireEvent.click(box("bug"));
    fireEvent.click(box("bug"));
    expect(screen.queryByRole("table", { name: "Changes to approve" })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Approve with edits" }).disabled).toBe(true);
  });

  it("finds the smallest line change, and stays fast for very long text", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc").map((line) => `${line.kind}:${line.text}`)).toEqual(["same:a", "removed:b", "added:x", "same:c"]);
    const long = Array.from({ length: 2_000 }, (_, index) => String(index)).join("\n");
    expect(lineDiff(long, `${long}\nend`)).toHaveLength(4_001);
  });
});

describe("start form", () => {
  it.each([[{ issueNumber: 7 }, '{\n  "issueNumber": 7\n}'], [undefined, "{}"]])("suggests the project's own example input", async (exampleInput, expected) => {
    stubFetch({ "GET /workflows": { workflows: [workflow] }, "GET /workflows/crm.update": { workflow: { ...workflow, ...(exampleInput ? { exampleInput } : {}) } } });
    render(<WorkflowsPage selectedId="crm.update" project={{ operations: { enabled: true } } as unknown as StudioProject} canExecute />);
    const input = await screen.findByLabelText<HTMLTextAreaElement>("Workflow input JSON");
    await waitFor(() => expect(input.value).toBe(expected));
  });
});
