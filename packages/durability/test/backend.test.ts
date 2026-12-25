import { describe, expect, it } from "vitest";
import { DurableJobPayloadSchema, jobCode, retryDelayMs } from "../src/index.js";

describe("retry backoff", () => {
  const limits = { baseMs: 2_000, maxMs: 60_000 };
  it("doubles from the base and stops at the maximum", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 1_000].map((count) => retryDelayMs(count, limits))).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  });
  it("spreads a delay by at most a fifth, and never above it", () => {
    expect([0, 0.5, 1, 7, -3].map((spread) => retryDelayMs(1, { ...limits, spread }))).toEqual([4_000, 3_600, 3_200, 3_200, 4_000]);
  });
});

describe("job contract", () => {
  it("names intent only: unknown kinds and extra fields are refused", () => {
    expect(DurableJobPayloadSchema.safeParse({ kind: "resume", trigger: "approval", approvalId: "approval.1" }).success).toBe(true);
    for (const bad of [{ kind: "execute" }, { kind: "resume", trigger: "auto_retry" }, { kind: "resume", trigger: "manual", payload: {} }, { kind: "retry" }, { kind: "retry", fromSequence: -1 }, { kind: "start", values: 1 }]) expect(DurableJobPayloadSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it("never stores free text as a code", () => {
    expect(jobCode("RATE_LIMITED")).toBe("RATE_LIMITED");
    for (const bad of [undefined, "", "password=hunter2 failed", "x".repeat(500)]) expect(jobCode(bad)).toBe("UNCLASSIFIED_FAILURE");
  });
});
