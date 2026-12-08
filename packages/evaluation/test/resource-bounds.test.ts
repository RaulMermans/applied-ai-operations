import { describe, expect, it } from "vitest";
import { parseEvalDataset } from "../src/dataset.js";

describe("evaluation dataset resource bounds", () => {
  it("rejects oversized source before schema parse", () => {
    const huge = `{"schemaVersion":2,"id":"x","version":"1.0.0","name":"x","cases":[],"pad":"${"a".repeat(1024 * 1024)}"}`;
    const parsed = parseEvalDataset(huge, "json");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code).toBe("EVAL_DATASET_INVALID");
  });

  it("rejects cyclic YAML aliases as unsafe JSON", () => {
    const parsed = parseEvalDataset("root: &a\n  nested: *a\n", "yaml");
    expect(parsed.ok).toBe(false);
  });
});
