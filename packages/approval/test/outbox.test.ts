import { describe, expect, it } from "vitest";
import type { ApprovalEditPolicy, ApprovalRecord, JsonObject } from "@aao/contracts";
import { describeOutbox, outboxFields } from "../src/index.js";

const policy: ApprovalEditPolicy = { editable: [
  { path: "arguments.newType", currentPath: "arguments.expectedType", allowedValues: ["Customer", "Partner"] },
  { path: "arguments.labels", currentPath: "arguments.previous.labels", type: "string_list", allowedValues: ["bug", "docs"], maxItems: 2 },
  { path: "arguments.comment", type: "text", format: "markdown", maxLength: 100 },
  { path: "arguments.absent", allowedValues: ["x"] },
] };
const proposed: JsonObject = { arguments: { expectedType: "Lead", newType: "Partner", previous: { labels: ["bug"], comment: "guess" }, labels: ["docs"], comment: "Hello" } };
const record = (over: object = {}) => ({
  schemaVersion: 1, approvalId: "approval.1", runId: "run.1", nodeId: "approve", status: "pending", requestFingerprint: "f".repeat(64),
  requestedBy: { id: "alice", type: "user" }, requiredApproverRoleIds: ["manager"], permissionClasses: [], allowSelfApproval: false, requestedAt: "2026-01-01T00:00:00.000Z", editPolicy: policy, ...over,
}) as unknown as ApprovalRecord;

describe("Outbox fields (ADR-054)", () => {
  it("take the old value only from the path that the policy declares, and never guess it", () => {
    expect(outboxFields(policy, proposed)).toEqual([
      { path: "arguments.newType", type: "choice", current: "Lead", proposed: "Partner" },
      { path: "arguments.labels", type: "string_list", current: ["bug"], proposed: ["docs"] },
      { path: "arguments.comment", type: "text", format: "markdown", proposed: "Hello" },
    ]);
  });

  it("show an old value of null, which is not the same as an unknown one", () => {
    const [field] = outboxFields({ editable: [{ path: "p", currentPath: "was", allowedValues: ["x"] }] }, { p: "x", was: null });
    expect(field).toEqual({ path: "p", type: "choice", current: null, proposed: "x" });
  });
});

describe("the description of an Outbox item", () => {
  it("offers edits and no approved payload while the Approval waits", () => {
    const item = describeOutbox(record(), proposed);
    expect(item).toMatchObject({ status: "pending", proposed, changes: [] });
    expect(item.editable.map((field) => field.path)).toEqual(["arguments.newType", "arguments.labels", "arguments.comment"]);
    expect(item).not.toHaveProperty("approved");
    expect(item).not.toHaveProperty("decidedBy");
  });

  it("shows the edited payload of the record, whatever subject the caller passes", () => {
    const approved = { arguments: { ...proposed.arguments as JsonObject, newType: "Customer" } };
    const decided = record({ status: "approved", resolvedBy: { id: "bob", type: "user" }, resolvedAt: "2026-01-01T00:01:00.000Z", decision: { reason: "Contract.", edit: { proposed, approved } } });
    const item = describeOutbox(decided, { arguments: { newType: "Forged" } });
    expect(item).toMatchObject({ proposed, approved, editable: [], reason: "Contract.", decidedBy: "bob", changes: [{ path: "arguments.newType", proposed: "Partner", approved: "Customer" }] });
    expect(item.fields[0]).toMatchObject({ current: "Lead", proposed: "Partner", approved: "Customer" });
  });

  it("has no approved payload after a rejection", () => {
    expect(describeOutbox(record({ status: "rejected", resolvedBy: { id: "bob", type: "user" } }), proposed)).not.toHaveProperty("approved");
  });
});
