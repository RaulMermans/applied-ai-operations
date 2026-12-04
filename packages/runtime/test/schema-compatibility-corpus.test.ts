import { describe, expect, it } from "vitest";
import { NodeAttemptOutcomeSchema, RuntimeFailureSchema } from "../src/execution-records.js";
import { RuntimeExecutionSnapshotSchema } from "../src/execution-snapshot.js";

const snapshot = {
  schemaVersion: 2 as const,
  run: {
    schemaVersion: 1 as const,
    runId: "run.corpus",
    workflowId: "sales.lead-qualification",
    workflowVersion: "1.0.0",
    status: "RUNNING" as const,
    createdAt: "2026-09-23T12:00:00.000Z",
    updatedAt: "2026-09-23T12:05:00.000Z",
    currentNodeId: "intake",
  },
  stateSnapshot: { runId: "run.corpus", revision: 0, values: { ok: true }, capturedAt: "2026-09-23T12:05:00.000Z" },
  nodeStatusesById: { intake: "READY" as const, final: "PENDING" as const },
  step: 0,
};

describe("Runtime execution result corpus", () => {
  it("accepts a safe snapshot and structured outcomes, and rejects RUNNING nodes or extra fields", () => {
    expect(RuntimeExecutionSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(RuntimeExecutionSnapshotSchema.safeParse({ ...snapshot, nodeStatusesById: { intake: "RUNNING", final: "PENDING" } }).success).toBe(false);
    expect(NodeAttemptOutcomeSchema.safeParse({ kind: "success", output: { saved: true } }).success).toBe(true);
    expect(NodeAttemptOutcomeSchema.safeParse({ kind: "failure", code: "NODE_EXECUTION_FAILED", category: "EXECUTION", message: "failed" }).success).toBe(true);
    expect(RuntimeFailureSchema.safeParse({ code: "NODE_EXECUTION_FAILED", message: "failed" }).success).toBe(true);
    expect(RuntimeFailureSchema.safeParse({ code: "NODE_EXECUTION_FAILED", message: "failed", stack: "Error" }).success).toBe(false);
  });
});
