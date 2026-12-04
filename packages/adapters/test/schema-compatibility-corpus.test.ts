import { describe, expect, it } from "vitest";
import { AAO_ADAPTER_CONTRACT_VERSION, AdapterManifestSchema, validateAdapterManifest } from "../src/index.js";

const modelManifest = {
  schemaVersion: 1,
  adapterContractVersion: AAO_ADAPTER_CONTRACT_VERSION,
  id: "test.model-adapter",
  version: "1.0.0",
  kind: "model",
  capabilities: [
    { capability: "model.text_generation", support: "supported" },
    { capability: "model.structured_output", support: "supported" },
    { capability: "model.usage", support: "supported" },
    { capability: "model.cancellation", support: "unsupported" },
    { capability: "model.tool_call_response", support: "unsupported" },
  ],
};

describe("Adapter manifest corpus", () => {
  it("accepts a complete model manifest and rejects unknown authority fields", () => {
    expect(AdapterManifestSchema.safeParse(modelManifest).success).toBe(true);
    expect(validateAdapterManifest(modelManifest).ok).toBe(true);
    expect(AdapterManifestSchema.safeParse({ ...modelManifest, permissions: ["admin"] }).success).toBe(false);
    expect(AdapterManifestSchema.safeParse({ ...modelManifest, apiKey: "sk-live" }).success).toBe(false);
    expect(AdapterManifestSchema.safeParse({ ...modelManifest, capabilities: modelManifest.capabilities.slice(0, 2) }).success).toBe(false);
  });
});
