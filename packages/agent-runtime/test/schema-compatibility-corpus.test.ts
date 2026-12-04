import { describe, expect, it } from "vitest";
import { AgentDecisionSchema } from "../src/types.js";

describe("Agent decision corpus", () => {
  it("accepts CONTINUE/COMPLETE decisions and rejects authority-bearing extras", () => {
    expect(AgentDecisionSchema.safeParse({ action: "COMPLETE", output: "ready" }).success).toBe(true);
    expect(AgentDecisionSchema.safeParse({ action: "CONTINUE", output: "draft" }).success).toBe(true);
    expect(AgentDecisionSchema.safeParse({ action: "COMPLETE", output: "ready", tools: [] }).success).toBe(false);
    expect(AgentDecisionSchema.safeParse({ action: "COMPLETE", output: "ready", maxIterations: 9 }).success).toBe(false);
    expect(AgentDecisionSchema.safeParse({ action: "STOP", output: "ready" }).success).toBe(false);
  });
});
