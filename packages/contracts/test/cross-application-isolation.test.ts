import { describe, expect, it } from "vitest";
import { ApprovalRecordSchema, WorkflowSchema, canonicalJsonStringify } from "../src/index.js";
import { approvalRecordFixture, governedOperationalWorkflowFixture, minimalWorkflowFixture } from "./fixtures.js";

describe("Cross-application schema isolation on current Zod 3", () => {
  it("concurrent independent parses do not mix company-shaped workflow data", async () => {
    const [a, b] = await Promise.all([
      Promise.resolve(WorkflowSchema.parse(minimalWorkflowFixture)),
      Promise.resolve(WorkflowSchema.parse(governedOperationalWorkflowFixture)),
    ]);
    expect(a.id).toBe("intake.minimal-example");
    expect(b.id).toBe("sales.lead-qualification");
    expect(canonicalJsonStringify(a)).not.toBe(canonicalJsonStringify(b));
  });

  it("approval records from two companies remain distinct after parse", () => {
    const companyA = ApprovalRecordSchema.parse(approvalRecordFixture);
    const companyB = ApprovalRecordSchema.parse({
      ...approvalRecordFixture,
      approvalId: "approval-0002",
      runId: "run-company-b",
      requestFingerprint: "b".repeat(64),
    });
    expect(companyA.runId).toBe("run-0001");
    expect(companyB.runId).toBe("run-company-b");
    expect(companyA.requestFingerprint).not.toBe(companyB.requestFingerprint);
  });
});
