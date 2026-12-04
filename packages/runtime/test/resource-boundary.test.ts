import { describe, expect, it } from "vitest";
import { JSON_SAFETY_LIMITS, isJsonSafe } from "../src/json-safety.js";
import { parseExecutionHistory } from "../src/execution-records.js";

describe("resource-boundary regressions", () => {
  it("rejects oversized arrays and deep objects before schema parse", () => {
    expect(isJsonSafe(Array(JSON_SAFETY_LIMITS.maxValues + 1).fill(0))).toBe(false);
    let deep: unknown = null;
    for (let i = 0; i < JSON_SAFETY_LIMITS.maxDepth + 1; i++) deep = { nested: deep };
    expect(isJsonSafe(deep)).toBe(false);
    expect(parseExecutionHistory(Array(JSON_SAFETY_LIMITS.maxValues + 1).fill({}))).toBeUndefined();
  });

  it("does not silently truncate an oversized collection", () => {
    const oversized = Array.from({ length: 10_001 }, () => ({
      nodeId: "n1",
      kind: "deterministic",
      step: 1,
      status: "SUCCEEDED",
      stateRevisionBefore: 0,
      stateRevisionAfter: 1,
      attemptCount: 1,
    }));
    expect(parseExecutionHistory(oversized)).toBeUndefined();
  });

  it("normal small JSON remains within a cheap bound", () => {
    const started = Date.now();
    for (let i = 0; i < 1_000; i++) {
      expect(isJsonSafe({ a: 1, b: [true, null, "ok"] })).toBe(true);
    }
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
