import { describe, expect, it } from "vitest";
import { JSON_COLLECTION_LIMITS, JSON_SAFETY_LIMITS, JsonArraySchema, JsonValueSchema, isJsonSafe, WORKFLOW_LIMITS, WorkflowSchema } from "../src/index.js";
import { minimalWorkflowFixture } from "./fixtures.js";

describe("JSON collection bounds", () => {
  it("accepts a small array within the documented maximum", () => {
    const value = Array.from({ length: 8 }, (_, i) => i);
    expect(JsonArraySchema.safeParse(value).success).toBe(true);
    expect(isJsonSafe(value)).toBe(true);
  });

  it("rejects an array longer than the JSON collection limit before allocating issue-per-element", () => {
    const oversized = Array.from({ length: JSON_COLLECTION_LIMITS.maxArrayLength + 1 }, () => 1);
    expect(isJsonSafe(oversized)).toBe(false);
    expect(JsonArraySchema.safeParse(oversized).success).toBe(false);
  });

  it("rejects a workflow with too many nodes using a structured schema error", () => {
    const nodes = Array.from({ length: WORKFLOW_LIMITS.maxNodes + 1 }, (_, i) => ({
      id: `n${i}`,
      kind: "deterministic" as const,
      config: {},
    }));
    const parsed = WorkflowSchema.safeParse({ ...minimalWorkflowFixture, nodes, edges: [] });
    expect(parsed.success).toBe(false);
  });

  it("JSON_SAFETY_LIMITS remain aligned with collection limits", () => {
    expect(JSON_SAFETY_LIMITS.maxValues).toBe(JSON_COLLECTION_LIMITS.maxArrayLength);
  });
});

describe("JsonValueSchema unknown-field and record semantics", () => {
  it("accepts two-argument record objects and rejects functions", () => {
    expect(JsonValueSchema.safeParse({ a: 1, b: [true, null] }).success).toBe(true);
    expect(JsonValueSchema.safeParse({ fn: () => 1 }).success).toBe(false);
  });
});
