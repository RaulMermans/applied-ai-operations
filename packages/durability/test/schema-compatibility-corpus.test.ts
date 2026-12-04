import { describe, expect, it } from "vitest";
import { DurableCheckpointSchema, checkpointIdFor } from "../src/contracts.js";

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
  stateSnapshot: { runId: "run.corpus", revision: 0, values: {}, capturedAt: "2026-09-23T12:05:00.000Z" },
  nodeStatusesById: { intake: "READY" as const, final: "PENDING" as const },
  step: 0,
};

const checkpoint = {
  schemaVersion: 1 as const,
  checkpointId: checkpointIdFor(0),
  sequence: 0,
  runId: "run.corpus",
  workflowId: "sales.lead-qualification",
  workflowVersion: "1.0.0",
  planFingerprint: "a".repeat(64),
  createdAt: "2026-09-23T12:05:00.000Z",
  executionSnapshot: snapshot,
  executionHistory: [],
};

describe("Durable checkpoint corpus", () => {
  it("accepts a coherent checkpoint and rejects identity mismatches or unknown fields", () => {
    expect(DurableCheckpointSchema.safeParse(checkpoint).success).toBe(true);
    expect(DurableCheckpointSchema.safeParse({ ...checkpoint, secret: "x" }).success).toBe(false);
    expect(DurableCheckpointSchema.safeParse({ ...checkpoint, runId: "run.other" }).success).toBe(false);
    expect(DurableCheckpointSchema.safeParse({ ...checkpoint, checkpointId: checkpointIdFor(1) }).success).toBe(false);
    expect(DurableCheckpointSchema.safeParse({ ...checkpoint, executionHistory: Array.from({ length: 10_001 }, () => ({
      nodeId: "intake",
      kind: "deterministic",
      step: 1,
      status: "SUCCEEDED",
      stateRevisionBefore: 0,
      stateRevisionAfter: 1,
      attemptCount: 1,
    })) }).success).toBe(false);
  });
});
