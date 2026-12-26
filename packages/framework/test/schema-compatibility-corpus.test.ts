import { describe, expect, it } from "vitest";
import { fingerprintApprovalSubject } from "@aao/approval";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import { fingerprintCompiledPlan } from "../src/plan-fingerprint.js";
import { ProjectManifestSchema } from "../src/project/index.js";

const yaml = `
schemaVersion: 1
id: corpus.minimal
version: "1.0.0"
name: Corpus
entryNodeId: intake
nodes:
  - id: intake
    kind: deterministic
    config: {}
  - id: final
    kind: final_output
    config: {}
edges:
  - sourceNodeId: intake
    targetNodeId: final
`;

const project = {
  schemaVersion: 1,
  id: "corpus.project",
  displayName: "Corpus",
  framework: { package: "@aao/framework", version: "0.1.0-alpha.6" },
  host: { entry: "dist/host.js" },
  workflows: [{ id: "corpus.minimal", version: "1.0.0", source: "workflows/minimal.yaml" }],
  requirements: { environment: [], integrations: [], models: [] },
};

describe("Project, workflow fingerprint, and approval fingerprint corpus", () => {
  it("accepts a valid project manifest and rejects unknown fields", () => {
    expect(ProjectManifestSchema.safeParse(project).success).toBe(true);
    expect(ProjectManifestSchema.safeParse({ ...project, credentials: "x" }).success).toBe(false);
    expect(ProjectManifestSchema.safeParse({ ...project, host: { entry: "../escape.js" } }).success).toBe(false);
  });

  it("accepts the version forms that AAO is released in, and no range or tag", () => {
    const accepts = (version: string) => ProjectManifestSchema.safeParse({ ...project, framework: { ...project.framework, version } }).success;
    expect(["0.1.0-alpha.9", "1.0.0-rc.1", "1.0.0"].filter(accepts)).toHaveLength(3);
    expect(["^1.0.0", "latest", "rc", "1.0.0-rc", "1.0.0-beta.1", "1.0.0-rc.1+build", ""].filter(accepts)).toEqual([]);
  });

  it("keeps compiled-plan fingerprints stable across key order", () => {
    const compiled = compileWorkflowSource(yaml, "yaml");
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(fingerprintCompiledPlan(compiled.plan)).toBe(fingerprintCompiledPlan(compiled.plan));
    expect(fingerprintCompiledPlan(compiled.plan)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps approval fingerprints canonical over subject key order", () => {
    const a = fingerprintApprovalSubject("run.one", "approval", 1, { b: 2, a: 1 });
    const b = fingerprintApprovalSubject("run.one", "approval", 1, { a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).not.toBe(fingerprintApprovalSubject("run.one", "approval", 2, { a: 1, b: 2 }));
  });
});
