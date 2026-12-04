import { describe, expect, it } from "vitest";
import { ModelRequestSchema, ModelResultSchema } from "../src/types.js";

const request = {
  schemaVersion: 1,
  invocationId: "inv.1",
  messages: [{ role: "user", content: "Classify this lead." }],
  output: { kind: "text" },
};

describe("Model request and result corpus", () => {
  it("accepts provider-neutral requests/results and rejects SDK objects", () => {
    expect(ModelRequestSchema.safeParse(request).success).toBe(true);
    expect(ModelResultSchema.safeParse({ schemaVersion: 1, invocationId: "inv.1", modelBindingId: "binding.1", outputKind: "text", output: "ok" }).success).toBe(true);
    expect(ModelRequestSchema.safeParse({ ...request, abortSignal: {} }).success).toBe(false);
    expect(ModelRequestSchema.safeParse({ ...request, messages: [] }).success).toBe(false);
    expect(ModelResultSchema.safeParse({ schemaVersion: 1, invocationId: "inv.1", modelBindingId: "binding.1", outputKind: "text", output: { nested: true } }).success).toBe(false);
  });
});
