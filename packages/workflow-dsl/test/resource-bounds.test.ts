import { describe, expect, it } from "vitest";
import { WORKFLOW_LIMITS } from "@aao/contracts";
import { parseWorkflowSource } from "../src/parser.js";

describe("workflow source resource bounds", () => {
  it("rejects source larger than the documented byte cap before Zod parse", () => {
    const huge = `{"schemaVersion":1,"id":"x","version":"1.0.0","name":"x","entryNodeId":"a","nodes":[{"id":"a","kind":"final_output","config":{}}],"edges":[],"pad":"${"a".repeat(WORKFLOW_LIMITS.maxSourceBytes)}"}`;
    const parsed = parseWorkflowSource(huge, "json");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.diagnostics[0]?.code).toBe("PARSE_ERROR");
  });

  it("rejects cyclic YAML aliases without throwing", () => {
    const parsed = parseWorkflowSource("root: &a\n  nested: *a\n", "yaml");
    expect(parsed.ok).toBe(false);
  });

  it("rejects executable YAML tags", () => {
    const parsed = parseWorkflowSource("fn: !!js/function 'function () { return 1 }'\n", "yaml");
    expect(parsed.ok).toBe(false);
  });

  it("bounds diagnostics for an oversized node list", () => {
    const nodes = Array.from({ length: WORKFLOW_LIMITS.maxNodes + 1 }, (_, i) => `{"id":"n${i}","kind":"deterministic","config":{}}`).join(",");
    const source = `{"schemaVersion":1,"id":"x","version":"1.0.0","name":"x","entryNodeId":"n0","nodes":[${nodes}],"edges":[]}`;
    const parsed = parseWorkflowSource(source, "json");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.diagnostics.length).toBeGreaterThan(0);
    expect(parsed.diagnostics.length).toBeLessThanOrEqual(32);
    expect(parsed.diagnostics.every((item) => item.code === "SCHEMA_VALIDATION_ERROR")).toBe(true);
  });
});
