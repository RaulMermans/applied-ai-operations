import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ANALYST, MANAGER, createQualificationApp } from "../src/host.js";
import { SYNTHETIC_ACCOUNTS, createFixtureCrm } from "../src/fixture-crm.js";
import { accountQualificationWorkflow } from "../src/workflow.js";
import { WORKSPACE_LIMITS, readArtifact, writeArtifacts } from "../src/workspace.js";
import { HOSTILE_ARTIFACT_NAMES } from "./hostile-artifacts.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });
const state = (values = {}, runId = "run.a") => ({ runId, revision: 0, values });
const codeOf = (result: { ok: boolean; code?: string }) => result.code;

describe("case workspace", () => {
  it("writes and reads inside one Run and replaces an artifact by name", () => {
    const first = writeArtifacts(state(), { "brief.md": "one" });
    if (!first.ok) throw new Error(first.code);
    const second = writeArtifacts(state(first.value), { "brief.md": "two", "findings.json": "{}" });
    if (!second.ok) throw new Error(second.code);
    expect(readArtifact(state(second.value), "brief.md")).toEqual({ ok: true, value: "two" });
    expect(readArtifact(state(first.value), "brief.md")).toEqual({ ok: true, value: "one" });
    expect(codeOf(readArtifact(state(first.value), "findings.json"))).toBe("WORKSPACE_ARTIFACT_MISSING");
  });

  it.each(HOSTILE_ARTIFACT_NAMES)("refuses the artifact name %j for reads and writes", (name) => {
    expect(codeOf(writeArtifacts(state(), Object.fromEntries([[name, "x"]])))).toBe("WORKSPACE_ARTIFACT_NAME_INVALID");
    expect(codeOf(readArtifact(state(), name))).toBe("WORKSPACE_ARTIFACT_NAME_INVALID");
  });

  it("bounds each artifact by bytes, not characters", () => {
    expect(writeArtifacts(state(), { "brief.md": "x".repeat(WORKSPACE_LIMITS.maxArtifactBytes) }).ok).toBe(true);
    expect(codeOf(writeArtifacts(state(), { "brief.md": "é".repeat(WORKSPACE_LIMITS.maxArtifactBytes / 2 + 1) }))).toBe("WORKSPACE_ARTIFACT_TOO_LARGE");
  });

  it("refuses another Run's workspace and malformed workspace state", () => {
    const written = writeArtifacts(state(), { "brief.md": "private" });
    if (!written.ok) throw new Error(written.code);
    expect(codeOf(readArtifact(state(written.value, "run.b"), "brief.md"))).toBe("WORKSPACE_CROSS_RUN_REFUSED");
    expect(codeOf(writeArtifacts(state(written.value, "run.b"), { "brief.md": "x" }))).toBe("WORKSPACE_CROSS_RUN_REFUSED");
    expect(codeOf(readArtifact(state({ workspace: [] }), "brief.md"))).toBe("WORKSPACE_INVALID");
  });
});

async function waitingRun(scenario = "well_supported") {
  const root = mkdtempSync(join(tmpdir(), "aao-ws-"));
  roots.push(root);
  const seed = SYNTHETIC_ACCOUNTS[scenario]!;
  const fixture = createFixtureCrm(seed);
  const { app } = createQualificationApp({ principal: ANALYST, scenario, fixture, stateRoot: root });
  const prepared = app.prepareWorkflow(accountQualificationWorkflow);
  const waiting = await prepared.execute({ runId: "run.ws", initialState: { runId: "run.ws", revision: 0, values: { request: { accountId: seed.id, scenario } } } });
  const execution = waiting.execution!;
  expect(execution.run.status).toBe("WAITING_FOR_APPROVAL");
  return { app, prepared, fixture, seed, execution, approvalId: app.approvals.list()[0]!.approvalId };
}

describe("account qualification outbox", () => {
  it("leaves three artifacts for the reviewer and has not touched the CRM", async () => {
    const { execution, fixture } = await waitingRun();
    const brief = readArtifact(execution.state, "brief.md");
    expect(brief.ok && brief.value).toMatch(/# Case brief/);
    const draft = readArtifact(execution.state, "proposed-crm-update.json");
    expect(draft.ok && JSON.parse(draft.value)).toEqual(execution.state.values.proposal);
    expect(readArtifact(execution.state, "findings.json").ok).toBe(true);
    expect(fixture.mutationCount()).toBe(0);
  });

  it("writes the reviewer's corrected type to the CRM, never the draft", async () => {
    const { app, prepared, fixture, seed, execution, approvalId } = await waitingRun();
    const proposed = execution.state.values.proposal!;
    app.approvals.approveWithEdits(approvalId, MANAGER, { revision: execution.state.revision, proposed, changes: [{ path: "arguments.newType", value: "Reseller" }], reason: "Signed a reseller agreement." });
    expect(fixture.mutationCount()).toBe(0);
    const completed = await prepared.resume("run.ws");
    expect(completed.execution?.run.status).toBe("COMPLETED");
    expect(fixture.snapshot(seed.id)?.type).toBe("Reseller");
    expect(fixture.mutationCount()).toBe(1);
  });

  it("does not let a reviewer turn an abstention into a CRM write", async () => {
    const { app, fixture, execution, approvalId } = await waitingRun("insufficient");
    expect(() => app.approvals.approveWithEdits(approvalId, MANAGER, { revision: execution.state.revision, proposed: execution.state.values.proposal!, changes: [{ path: "arguments.newType", value: "Partner" }], reason: "I know better." })).toThrow("APPROVAL_EDIT_NOT_ALLOWED");
    expect(app.approvals.get(approvalId)?.status).toBe("pending");
    expect(fixture.mutationCount()).toBe(0);
  });
});
