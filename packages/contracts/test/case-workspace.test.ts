import { describe, expect, it } from "vitest";
import { CASE_WORKSPACE_LIMITS, checkCaseArtifact, defineCaseWorkspace, parseCaseWorkspace, type JsonObject } from "../src/index.js";

const files = defineCaseWorkspace({ artifacts: ["brief.md", "findings.json", "extra-1.md", "extra-2.md"] });
const run = (values: JsonObject = {}, runId = "run.a") => ({ runId, values });
const codeOf = (result: { ok: boolean; code?: string }) => result.code;
const written = (contents: Record<string, string>, from = run()) => {
  const result = files.write(from, contents);
  if (!result.ok) throw new Error(result.code);
  return result.value;
};

describe("case workspace contract", () => {
  it("keeps the exact stored form that Runs from before the contract have", () => {
    expect(written({ "brief.md": "one" })).toEqual({ workspace: { schemaVersion: 1, runId: "run.a", artifacts: { "brief.md": { schemaVersion: 1, name: "brief.md", contentType: "text/markdown", content: "one" } } } });
  });

  it("adds and replaces files without changing the state it was given", () => {
    const first = written({ "brief.md": "one" });
    const second = written({ "brief.md": "two", "findings.json": "{}" }, run(first));
    expect([files.read(run(first), "brief.md"), files.read(run(second), "brief.md")]).toEqual([{ ok: true, value: "one" }, { ok: true, value: "two" }]);
    expect(codeOf(files.read(run(first), "findings.json"))).toBe("WORKSPACE_ARTIFACT_MISSING");
    expect(codeOf(files.read(run(), "findings.json"))).toBe("WORKSPACE_ARTIFACT_MISSING");
  });

  it("refuses names that the Workflow did not declare, for reads and writes", () => {
    for (const name of ["other.md", "../brief.md", "constructor", "__proto__", ""]) {
      expect(codeOf(files.read(run(), name as never)), name).toBe("WORKSPACE_ARTIFACT_NAME_INVALID");
      expect(codeOf(files.write(run(), Object.fromEntries([[name, "x"]]))), name).toBe("WORKSPACE_ARTIFACT_NAME_INVALID");
    }
  });

  it("bounds each file and their sum by bytes, and writes nothing when one is refused", () => {
    const full = "x".repeat(CASE_WORKSPACE_LIMITS.maxArtifactBytes);
    expect(codeOf(files.write(run(), { "brief.md": `${full}x` }))).toBe("WORKSPACE_ARTIFACT_TOO_LARGE");
    expect(codeOf(files.write(run(), { "brief.md": "é".repeat(CASE_WORKSPACE_LIMITS.maxArtifactBytes / 2 + 1) }))).toBe("WORKSPACE_ARTIFACT_TOO_LARGE");
    const three = written({ "brief.md": full, "findings.json": full, "extra-1.md": full });
    expect(codeOf(files.write(run(three), { "extra-2.md": "x" }))).toBe("WORKSPACE_TOO_LARGE");
  });

  it("refuses the Workspace of another Run, and state that is not a Workspace", () => {
    const other = run(written({ "brief.md": "private" }), "run.b");
    expect([codeOf(files.read(other, "brief.md")), codeOf(files.write(other, { "brief.md": "x" }))]).toEqual(["WORKSPACE_CROSS_RUN_REFUSED", "WORKSPACE_CROSS_RUN_REFUSED"]);
    for (const workspace of [[], "text", null, { schemaVersion: 2, runId: "run.a", artifacts: {} }, { schemaVersion: 1, runId: "run.a", artifacts: {}, more: 1 }]) {
      expect(codeOf(parseCaseWorkspace({ workspace }, "run.a"))).toBe("WORKSPACE_INVALID");
    }
    expect(parseCaseWorkspace({}, "run.a")).toEqual({ ok: true, value: undefined });
  });

  it("does not carry a damaged file into the next write", () => {
    const values = { workspace: { schemaVersion: 1, runId: "run.a", artifacts: { "findings.json": { content: 5 } } } } as unknown as JsonObject;
    expect(codeOf(files.write(run(values), { "brief.md": "x" }))).toBe("WORKSPACE_ARTIFACT_INVALID");
    expect(codeOf(checkCaseArtifact("brief.md", { schemaVersion: 1, name: "brief.md", contentType: "text/html", content: "x" }))).toBe("WORKSPACE_ARTIFACT_INVALID");
  });

  it.each([[[]], [["brief.html"]], [["a/b.md"]], [["Brief.md"]], [["a.md", "a.md"]], [Array.from({ length: 9 }, (_, index) => `f${index}.md`)]])("refuses the declaration %j", (artifacts) => {
    expect(() => defineCaseWorkspace({ artifacts })).toThrow(TypeError);
  });
});
