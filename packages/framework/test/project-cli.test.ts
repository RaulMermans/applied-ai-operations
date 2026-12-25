import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { inspectProject, projectFile } from "../src/project/index.js";
import { runCli } from "../src/cli/run.js";

const roots: string[] = [];
const makeRoot = () => { const root = mkdtempSync(join(tmpdir(), "aao-project-test-")); roots.push(root); return root; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const cli = (cwd: string, ...args: string[]) => runCli(args, { cwd });

async function starter() {
  const root = makeRoot();
  expect((await cli(root, "init", "example-project")).exitCode).toBe(0);
  const project = join(root, "example-project");
  return { root, project };
}
function manifest(project: string) { return JSON.parse(readFileSync(join(project, "aao.project.json"), "utf8")); }
function saveManifest(project: string, value: unknown) { writeFileSync(join(project, "aao.project.json"), JSON.stringify(value)); }
function installed(project: string) {
  const target = join(project, "node_modules/@aao/framework");
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "package.json"), JSON.stringify({ version: "0.1.0-alpha.9" }));
}
function host(project: string, authorized = true) {
  const framework = pathToFileURL(join(import.meta.dirname, "../dist/index.js")).href;
  const source = `import { createAAO, defineGovernance, defineTool } from ${JSON.stringify(framework)};
export let calls = 0;
export function createProjectHost() {
 const governance = defineGovernance({ actors: [{ id: "demo.analyst", type: "user" }], roles: [{ id: "analyst", version: "1.0.0", permissionClasses: ["read_only"] }], bindings: ${authorized ? '[{ id: "binding", actorId: "demo.analyst", roleId: "analyst", status: "active" }]' : "[]"}, policies: [] });
 const tool = defineTool({ spec: { schemaVersion: 1, id: "demo.account.lookup", version: "1.0.0", name: "Lookup", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, outputSchema: { type: "object", properties: { matches: { type: "array", items: { type: "string" } } }, required: ["matches"] }, permissionClasses: ["read_only"] }, handler: { async execute({ input }) { calls++; return { ok: true, output: { matches: [input.query] } }; } } });
 return { app: createAAO({ governance, principalForRun: () => ({ id: "demo.analyst", type: "user" }), tools: [tool] }), registrations: [{ id: "account-lookup", version: "1.0.0", source: "workflows/account-lookup.yaml" }] };
}`;
  mkdirSync(join(project, "dist"), { recursive: true });
  writeFileSync(join(project, "dist/host.js"), source);
}

describe("project contract and inert inspection", () => {
  it("creates deterministic, complete starter files and never installs dependencies", async () => {
    const { project } = await starter();
    expect(manifest(project).schemaVersion).toBe(1);
    expect(readFileSync(join(project, "src/host.ts"), "utf8")).toContain("DEMONSTRATION IDENTITY ONLY");
    expect(readFileSync(join(project, "workflows/account-lookup.yaml"), "utf8")).toContain("demo.account.lookup");
    expect(() => readFileSync(join(project, "node_modules/@aao/framework/package.json"))).toThrow();
  });
  it.each(["Example", "../escape", "a/b", "a..b", "a b", "-bad"])("rejects unsafe project identifier %s", async (name) => {
    const root = makeRoot();
    expect((await cli(root, "init", name)).exitCode).toBe(2);
  });
  it("refuses an existing destination without changing it", async () => {
    const { root, project } = await starter();
    const before = readFileSync(join(project, "aao.project.json"), "utf8");
    expect((await cli(root, "init", "example-project")).exitCode).toBe(2);
    expect(readFileSync(join(project, "aao.project.json"), "utf8")).toBe(before);
  });
  it("reports missing manifest with remediation", async () => {
    const result = await cli(makeRoot(), "doctor", "--format", "json");
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).diagnostics[0].code).toBe("PROJECT_MANIFEST_UNAVAILABLE");
  });
  it.each([
    ["schemaVersion", 2, "PROJECT_SCHEMA_UNSUPPORTED"],
    ["host", { entry: "../escape.js" }, "PROJECT_MANIFEST_INVALID"],
    ["host", { entry: "https://bad.example/x.js" }, "PROJECT_MANIFEST_INVALID"],
  ])("rejects malformed %s", async (key, value, code) => {
    const { project } = await starter(); const data = manifest(project); data[key] = value; saveManifest(project, data);
    expect(inspectProject(project, "0.1.0-alpha.9").diagnostics[0]?.code).toBe(code);
  });
  it("rejects duplicate workflow identity", async () => {
    const { project } = await starter(); const data = manifest(project); data.workflows.push(data.workflows[0]); saveManifest(project, data);
    expect(inspectProject(project, "0.1.0-alpha.9").diagnostics[0]?.code).toBe("PROJECT_MANIFEST_INVALID");
  });
  it("refuses workflow symlink escape and path traversal", async () => {
    const { root, project } = await starter();
    expect(() => projectFile(project, "../outside")).toThrow();
    writeFileSync(join(root, "outside.yaml"), "secret");
    rmSync(join(project, "workflows/account-lookup.yaml"));
    symlinkSync(join(root, "outside.yaml"), join(project, "workflows/account-lookup.yaml"));
    expect(inspectProject(project, "0.1.0-alpha.9").diagnostics.some((item) => item.code === "PROJECT_WORKFLOW_UNAVAILABLE")).toBe(true);
  });
  it("reports missing environment names without printing values", async () => {
    const { project } = await starter(); installed(project); host(project);
    const data = manifest(project); data.requirements.environment = ["SECRET_TEST_VALUE"]; saveManifest(project, data);
    const result = await cli(project, "doctor", "--format", "json");
    expect(result.stdout).toContain("PROJECT_ENV_MISSING");
    // Hosted mode asks about one tenant's environment, not the process's (ADR-052).
    const missing = (environment: Record<string, string>) => inspectProject(project, "0.1.0-alpha.9", environment).diagnostics.some((item) => item.code === "PROJECT_ENV_MISSING");
    expect([missing({ SECRET_TEST_VALUE: "set" }), missing({ ...process.env as Record<string, string> })]).toEqual([false, true]);
    expect(result.stdout).not.toContain("sk-live");
  });
  it("compiles a workflow statically but does not claim host readiness", async () => {
    const { project } = await starter(); installed(project); host(project);
    const result = JSON.parse((await cli(project, "doctor", "--format", "json")).stdout);
    expect(result.status).toBe("NOT_VERIFIED");
    expect(result.diagnostics.some((item: { status: string }) => item.status === "READY")).toBe(true);
    expect(result.workflows[0].planFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
  it("discovers workflows even before a trusted host is compiled", async () => {
    const { project } = await starter();
    const result = await cli(project, "workflow", "list", "--format", "json");
    expect(JSON.parse(result.stdout)[0].id).toBe("account-lookup");
  });
  it("reports an invalid registered Workflow without importing host code", async () => {
    const { project } = await starter(); installed(project);
    mkdirSync(join(project, "dist"));
    writeFileSync(join(project, "dist/host.js"), `import "node:fs"; throw new Error("host executed");`);
    writeFileSync(join(project, "workflows/account-lookup.yaml"), "not: a workflow\n");
    const result = await cli(project, "doctor", "--format", "json");
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("PROJECT_WORKFLOW_INVALID");
    expect(result.stdout).not.toContain("host executed");
  });
  it("reports an incompatible Framework installation", async () => {
    const { project } = await starter(); installed(project); host(project);
    writeFileSync(join(project, "node_modules/@aao/framework/package.json"), JSON.stringify({ version: "0.1.0-alpha.1" }));
    expect(inspectProject(project, "0.1.0-alpha.9").diagnostics.some((item) => item.code === "PROJECT_FRAMEWORK_INSTALL_MISMATCH")).toBe(true);
  });
});

describe("trusted host and canonical execution", () => {
  it("requires explicit host selection and code execution acknowledgement", async () => {
    const { project } = await starter(); installed(project); host(project);
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--trust-host");
  });
  it("executes an authorized read-only workflow through Framework Runtime", async () => {
    const { project } = await starter(); installed(project); host(project);
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json");
    expect(result.exitCode).toBe(0);
    const body = JSON.parse(result.stdout);
    expect(body).toMatchObject({ status: "COMPLETED", outcome: "completed", workflow: { id: "account-lookup", version: "1.0.0" } });
    expect(body.planFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
  it("denies an unauthorized principal before handler invocation", async () => {
    const { project } = await starter(); installed(project); host(project, false);
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json");
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stdout).status).toBe("FAILED");
    const module = await import(pathToFileURL(join(project, "dist/host.js")).href);
    expect(module.calls).toBe(0);
  });
  it("ignores input fields that claim principal identity", async () => {
    const { project } = await starter(); installed(project); host(project, false);
    writeFileSync(join(project, "examples/input.json"), JSON.stringify({ query: "Acme", principal: { id: "demo.analyst", type: "user" } }));
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json");
    expect(result.exitCode).toBe(4);
  });
  it("rejects oversized input before host execution", async () => {
    const { project } = await starter(); installed(project); host(project);
    writeFileSync(join(project, "examples/input.json"), " ".repeat(1024 * 1024 + 1));
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("PROJECT_INPUT_INVALID");
  });
  it("rejects host selection that differs from the manifest", async () => {
    const { project } = await starter(); installed(project); host(project);
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "other.js", "--trust-host");
    expect(result.exitCode).toBe(2);
  });
  it("rejects duplicate CLI options", async () => {
    const { project } = await starter();
    expect((await cli(project, "doctor", "--format", "json", "--format", "text")).stderr).toContain("duplicate option");
  });
  it("blocks unsupported external side effects before their handler", async () => {
    const { project } = await starter(); installed(project); host(project);
    const file = join(project, "dist/host.js");
    writeFileSync(file, readFileSync(file, "utf8").replace('permissionClasses: ["read_only"] }, handler:', 'permissionClasses: ["external_side_effect"] }, handler:'));
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json");
    expect(result.exitCode).not.toBe(0);
    const module = await import(pathToFileURL(file).href);
    expect(module.calls).toBe(0);
  });
  it("reports approval waiting and never invokes the gated handler", async () => {
    const { project } = await starter(); installed(project); host(project);
    writeFileSync(join(project, "workflows/account-lookup.yaml"), `schemaVersion: 1
id: account-lookup
version: "1.0.0"
name: Approval gated lookup
entryNodeId: approve
nodes:
  - id: approve
    kind: approval
    config:
      subjectStateKey: request
      permissionClasses: [read_only]
      requiredApproverRoleIds: [analyst]
  - id: lookup
    kind: tool
    config:
      toolRef: { id: demo.account.lookup, version: "1.0.0" }
      inputStateKey: request
      resultStateKey: accounts
  - id: done
    kind: final_output
    config: {}
edges:
  - { sourceNodeId: approve, targetNodeId: lookup }
  - { sourceNodeId: lookup, targetNodeId: done }
`);
    const result = await cli(project, "run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json");
    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "WAITING_FOR_APPROVAL", outcome: "waiting_for_approval", approvalState: "waiting" });
    const module = await import(pathToFileURL(join(project, "dist/host.js")).href);
    expect(module.calls).toBe(0);
  });
  it.each(["missing", "../escape", "https://bad.example/x.json"])("rejects unsafe input %s", async (input) => {
    const { project } = await starter(); installed(project); host(project);
    expect((await cli(project, "run", "account-lookup", "--input", input, "--host", "dist/host.js", "--trust-host")).exitCode).toBe(2);
  });
  it("static run listing requires an explicit durability root", async () => {
    const { project } = await starter();
    const missing = await cli(project, "runs", "list", "--format", "json");
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("durability.store.root");
  });

  it("refuses unknown and ambiguous workflow selections", async () => {
    const { project } = await starter(); installed(project); host(project);
    expect((await cli(project, "run", "unknown", "--input", "examples/input.json")).exitCode).toBe(2);
    const data = manifest(project); data.workflows.push({ id: "account-lookup", version: "2.0.0", source: "workflows/account-lookup.yaml" }); saveManifest(project, data);
    expect((await cli(project, "run", "account-lookup", "--input", "examples/input.json")).stderr).toContain("PROJECT_WORKFLOW_AMBIGUOUS");
  });
});

describe("the outbox starter (ADR-054)", () => {
  it("is a complete project with an editable Outbox, and no template replaces the default by accident", async () => {
    const root = makeRoot();
    expect((await cli(root, "init", "support-desk", "--template", "outbox")).exitCode).toBe(0);
    const project = join(root, "support-desk");
    installed(project);
    const inspected = inspectProject(project, "0.1.0-alpha.9");
    expect(inspected.manifest?.workflows).toEqual([{ id: "ticket-triage", version: "1.0.0", source: "workflows/ticket-triage.yaml" }]);
    const workflow = await cli(project, "workflow", "validate", "workflows/ticket-triage.yaml");
    expect([workflow.exitCode, workflow.stderr]).toEqual([0, ""]);
    expect(readFileSync(join(project, "src/host.ts"), "utf8")).toContain("DEMONSTRATION IDENTITIES ONLY");
    expect((await cli(root, "init", "other", "--template", "nothing")).exitCode).not.toBe(0);
    expect((await cli(root, "init", "other", "--template", "constructor")).exitCode).not.toBe(0);
    expect((await cli(root, "init", "other")).exitCode).toBe(0);
    expect(manifest(join(root, "other")).workflows[0].id).toBe("account-lookup");
  });
});
