import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../apps/control-plane/src/app.js";
import { exportCorrection, projectWorkspace } from "../../../apps/control-plane/src/studio/case-workspace.js";
import { createProjectInspectionSource, createStudioHost } from "../../../apps/control-plane/src/studio/project-source.js";
import { createStudioOperationRuntime } from "../../../apps/control-plane/src/studio/operations.js";
import { createStudioSessionStore } from "../../../apps/control-plane/src/studio/session.js";
import { HOSTILE_ARTIFACT_NAMES } from "./hostile-artifacts.js";

const source = join(process.cwd(), "examples/account-qualification");
const base = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", "content-type": "application/json" };
const savedEnv = { ...process.env };
let root: string;
let app: FastifyInstance;
let sessions: ReturnType<typeof createStudioSessionStore>;
let requester: Record<string, string>;
let reviewer: Record<string, string>;

const login = async (id: string, authority: "execute" | "review", hostEntry: string) => {
  const token = randomBytes(16).toString("hex");
  sessions.addCredential({ token, oneTime: false, identity: { principal: { id, type: "user" }, authority, hostEntry } });
  const response = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers: base, payload: { token } });
  return { ...base, cookie: String(response.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": response.json().csrfToken as string };
};
const get = async (path: string) => (await app.inject({ method: "GET", url: `/api/v1/studio${path}`, headers: requester })).json();
const post = (path: string, headers: Record<string, string>, payload: unknown = {}) => app.inject({ method: "POST", url: `/api/v1/studio${path}`, headers, payload: payload as object });
const crm = () => existsSync(process.env.AAO_FIXTURE_CRM_STATE!) ? JSON.parse(readFileSync(process.env.AAO_FIXTURE_CRM_STATE!, "utf8")) as { accounts: Record<string, { type: string }>; puts: number } : { accounts: {}, puts: 0 };
const start = async (runId: string, scenario = "well_supported", accountId = "acc001") => {
  expect((await post("/workflows/account-qualification/runs", requester, { runId, input: { accountId, scenario } })).json().status).toBe("WAITING_FOR_APPROVAL");
  const { approvalId, requestFingerprint } = (await get(`/runs/${runId}`)).durable.wait as { approvalId: string; requestFingerprint: string };
  return { runId, approvalId, edit: { expectedFingerprint: requestFingerprint, reason: "Signed a reseller agreement.", changes: [{ path: "arguments.newType", value: "Reseller" }] as { path: string; value: unknown }[] } };
};
const expectPending = async (approvalId: string) => {
  const { approval } = await get(`/approvals/${approvalId}`);
  expect(approval.status).toBe("pending");
  expect(approval.outbox).toMatchObject({ status: "pending", evidence: "pending", changes: [] });
  expect(approval.outbox.approved).toBeUndefined();
  expect(crm().puts).toBe(0);
};

// A private copy of the built project: this suite never shares a writer lock with another one.
beforeEach(async () => {
  if (!existsSync(join(source, "dist/requester-host.js"))) throw new Error("Build examples/account-qualification before this proof.");
  root = mkdtempSync(join(tmpdir(), "aao-outbox-"));
  for (const item of ["aao.project.json", "workflows", "dist", "package.json"]) cpSync(join(source, item), join(root, item), { recursive: true });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir");
  process.env.AAO_EXECUTION_MODE = "fixture";
  process.env.AAO_FIXTURE_CRM_STATE = join(root, "crm.json");
  const operations = await createStudioOperationRuntime(root);
  expect(operations.capability.enabled).toBe(true);
  const inspectionSource = createProjectInspectionSource(root);
  sessions = createStudioSessionStore();
  app = buildApp({ inspectionSource, studio: createStudioHost({ mode: "project", projectRoot: root, inspectionSource, operations, allowedOrigin: base.origin }), studioSessions: sessions });
  requester = await login("demo.analyst", "execute", "dist/requester-host.js");
  reviewer = await login("demo.manager", "review", "dist/reviewer-host.js");
});
afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

describe("case workspace and outbox through the control plane", () => {
  it("shows attributed artifacts, then executes the proposal exactly as approved", async () => {
    const { runId, approvalId, edit } = await start("run.happy");
    const { workspace } = await get(`/runs/${runId}/workspace`);
    expect(workspace.withheld).toEqual([]);
    expect(Object.fromEntries(workspace.artifacts.map((item: { name: string; producer: { nodeId: string } }) => [item.name, item.producer.nodeId]))).toEqual({ "brief.md": "build_model_request", "findings.json": "validate", "proposed-crm-update.json": "validate" });
    for (const item of workspace.artifacts) {
      expect(item).toMatchObject({ byteSize: Buffer.byteLength(item.content), sha256: expect.stringMatching(/^[a-f0-9]{64}$/), producer: { attempt: 1, step: expect.any(Number), revision: expect.any(Number), recordedAt: expect.stringMatching(/Z$/) } });
    }
    const { approval } = await get(`/approvals/${approvalId}`);
    expect(approval.outbox.editable).toEqual([{ path: "arguments.newType", value: "Partner", allowedValues: ["Customer", "Partner", "Investor", "Reseller"] }]);
    expect(approval.workspace.artifacts).toHaveLength(3);
    // The server finds the file that repeats the proposal by content, so no page needs its name.
    expect(approval.workspace.artifacts.filter((item: { isProposal?: boolean }) => item.isProposal).map((item: { name: string }) => item.name)).toEqual(["proposed-crm-update.json"]);
    expect(approval.outbox.fields).toEqual([{ path: "arguments.newType", type: "choice", current: "Customer", proposed: "Partner" }]);
    expect(JSON.parse(workspace.artifacts.find((item: { name: string }) => item.name === "proposed-crm-update.json").content)).toEqual(approval.outbox.proposed);

    expect((await post(`/approvals/${approvalId}/resolve`, reviewer, { decision: "approved", expectedFingerprint: edit.expectedFingerprint })).statusCode).toBe(200);
    expect((await post(`/runs/${runId}/resume`, requester)).json().status).toBe("COMPLETED");
    expect(crm()).toMatchObject({ accounts: { acc001: { type: "Partner" } }, puts: 1 });
    expect((await get(`/runs/${runId}`)).outbox[0]).toMatchObject({ status: "approved", changes: [], evidence: "verified", decidedBy: "demo.manager" });
  }, 60_000);

  it("executes the edited values and keeps the exact diff, editor, time and reason", async () => {
    const { runId, approvalId, edit } = await start("run.edit");
    const edited = await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, edit);
    expect(edited.statusCode).toBe(200);
    expect(crm().puts).toBe(0);
    expect((await post(`/runs/${runId}/resume`, requester)).json().status).toBe("COMPLETED");
    expect(crm()).toMatchObject({ accounts: { acc001: { type: "Reseller" } }, puts: 1 });

    const detail = await get(`/runs/${runId}`);
    const [outbox] = detail.outbox;
    expect(outbox).toMatchObject({
      status: "approved", evidence: "verified", decidedBy: "demo.manager", decidedAt: edited.json().resolvedAt, reason: edit.reason, editable: [],
      changes: [{ path: "arguments.newType", proposed: "Partner", approved: "Reseller" }],
    });
    expect(outbox.proposed.arguments.newType).toBe("Partner");
    expect(outbox.approved).toEqual({ ...outbox.proposed, arguments: { ...outbox.proposed.arguments, newType: "Reseller" } });
    expect(detail.durable.externalActions).toHaveLength(1);
    expect(detail.durable.externalActions[0].outcome.status).toBe("confirmed");
    // The draft in the workspace is evidence. It still shows what the workflow proposed.
    expect(JSON.parse(detail.workspace.artifacts.find((item: { name: string }) => item.name === "proposed-crm-update.json").content).arguments.newType).toBe("Partner");
    const correction = exportCorrection(detail.summary, outbox, detail.workspace);
    expect(correction).toMatchObject({ decision: "edited", workflowVersion: "1.2.0", expected: outbox.approved, changes: outbox.changes, reason: edit.reason });
    expect(correction).toEqual(exportCorrection(detail.summary, outbox, detail.workspace));
    expect(correction!.artifacts.map((item) => item.name)).toEqual(["brief.md", "findings.json", "proposed-crm-update.json"]);
    expect(JSON.stringify(correction)).not.toMatch(/demo\.manager|# Case brief/);
    // One decision only, by either route.
    expect((await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, edit)).statusCode).toBe(409);
    expect((await post(`/runs/${runId}/resume`, requester)).json().status).toBe("COMPLETED");
    expect(crm().puts).toBe(1);
  }, 60_000);

  it("refuses edit-and-approve from the requester and forged review sessions", async () => {
    const { approvalId, edit } = await start("run.forged");
    const forged = [
      requester,
      await login("demo.analyst", "review", "dist/requester-host.js"),
      await login("demo.analyst", "review", "dist/reviewer-host.js"),
      await login("demo.outsider", "review", "dist/reviewer-host.js"),
      { ...reviewer, "x-aao-studio-csrf": "forged" },
      { ...reviewer, origin: "https://evil.example" },
    ];
    for (const headers of forged) {
      expect((await post(`/approvals/${approvalId}/edit-and-approve`, headers, edit)).statusCode).toBe(403);
      expect((await post(`/approvals/${approvalId}/resolve`, headers, { decision: "approved", expectedFingerprint: edit.expectedFingerprint })).statusCode).toBe(403);
    }
    const { cookie: _cookie, ...anonymous } = reviewer;
    expect((await post(`/approvals/${approvalId}/edit-and-approve`, anonymous, edit)).statusCode).toBe(401);
    await expectPending(approvalId);
  }, 60_000);

  it("refuses tampered edits and leaves the proposal decidable", async () => {
    const { runId, approvalId, edit } = await start("run.tamper");
    const change = (path: string, value: unknown) => ({ ...edit, changes: [{ path, value }] });
    const refused: [unknown, number][] = [
      ...["target.system", "target.resourceId", "operation", "toolRef.id", "arguments.accountId", "arguments.mode", "arguments.expectedType", "arguments.expectedVersionNumber", "providerPreconditions.expectedType", "arguments.unknown"].map((path): [unknown, number] => [change(path, "Reseller"), 422]),
      [change("arguments.newType", "Administrator"), 422],
      [change("arguments.newType", "Partner"), 422],
      [change("arguments.newType", { $ne: null }), 422],
      [change("__proto__.newType", "Reseller"), 422],
      [{ ...edit, changes: [...edit.changes, { path: "arguments.accountId", value: "acc002" }] }, 422],
      [{ ...edit, changes: [] }, 422],
      [{ ...edit, reason: "  " }, 422],
      [{ ...edit, reason: "x".repeat(1_001) }, 422],
      [{ ...edit, approvedPayload: {} }, 422],
      [[], 422],
      [{ ...edit, expectedFingerprint: "a".repeat(64) }, 409],
    ];
    for (const [payload, status] of refused) {
      const response = await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, payload);
      expect([response.statusCode, JSON.stringify(payload).slice(0, 120)]).toEqual([status, JSON.stringify(payload).slice(0, 120)]);
    }
    expect((await app.inject({ method: "POST", url: `/api/v1/studio/approvals/${approvalId}/edit-and-approve`, headers: reviewer, payload: "{not json" })).statusCode).toBe(400);
    // An edit sent to the plain route must not silently approve the original.
    expect((await post(`/approvals/${approvalId}/resolve`, reviewer, { decision: "approved", ...edit })).statusCode).toBe(422);
    expect((await post(`/approvals/approval.unknown/edit-and-approve`, reviewer, edit)).statusCode).toBe(404);
    await expectPending(approvalId);
    expect((await post(`/runs/${runId}/resume`, requester)).json().status).toBe("WAITING_FOR_APPROVAL");
    expect(crm().puts).toBe(0);
    expect((await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, edit)).statusCode).toBe(200);
  }, 60_000);

  it("has no effect after a rejection, even if an edit follows", async () => {
    const { runId, approvalId, edit } = await start("run.reject");
    await get(`/runs/${runId}/workspace`);
    expect((await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, { ...edit, changes: [{ path: "arguments.newType", value: "nope" }] })).statusCode).toBe(422);
    expect((await post(`/approvals/${approvalId}/resolve`, reviewer, { decision: "rejected", expectedFingerprint: edit.expectedFingerprint, reason: "Evidence is out of date." })).json().status).toBe("rejected");
    expect((await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, edit)).statusCode).toBe(409);
    expect((await post(`/runs/${runId}/resume`, requester)).json().status).toBe("FAILED");
    const detail = await get(`/runs/${runId}`);
    expect(detail.durable.externalActions ?? []).toEqual([]);
    expect(detail.outbox[0]).toMatchObject({ status: "rejected", reason: "Evidence is out of date.", evidence: "verified" });
    expect(detail.outbox[0].approved).toBeUndefined();
    expect(crm().puts).toBe(0);
  }, 60_000);

  it("reports a decision that no longer matches the audit chain, and does not execute it", async () => {
    const { runId, approvalId, edit } = await start("run.altered");
    await post(`/approvals/${approvalId}/edit-and-approve`, reviewer, edit);
    const directory = join(root, ".aao/state/approvals");
    const file = join(directory, readdirSync(directory)[0]!);
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace(edit.reason, "Nothing to see here."));
    expect((await get(`/approvals/${approvalId}`)).approval.outbox.evidence).toBe("mismatch");
    expect(exportCorrection({ workflowId: "w", workflowVersion: "1.0.0" }, (await get(`/approvals/${approvalId}`)).approval.outbox)).toBeUndefined();
    writeFileSync(file, original.replaceAll('"Reseller"', '"Investor"'));
    expect((await get(`/approvals/${approvalId}`)).approval.outbox.evidence).toBe("mismatch");
    expect((await post(`/runs/${runId}/resume`, requester)).json().status).not.toBe("COMPLETED");
    expect(crm().puts).toBe(0);
  }, 60_000);

  it("keeps each Run's workspace to itself", async () => {
    await start("run.one");
    await start("run.two", "contradictory", "acc003");
    const one = JSON.stringify((await get("/runs/run.one/workspace")).workspace);
    const two = JSON.stringify((await get("/runs/run.two/workspace")).workspace);
    expect(one).not.toBe(two);
    expect(one).toContain("acc001");
    expect(two).not.toContain("acc001");
    for (const id of ["..%2Frun.one", "run.two%2F..%2Frun.one", "%2Fetc%2Fpasswd", "run.missing"]) {
      const response = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${id}/workspace`, headers: requester });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.body).not.toContain("acc001");
    }
    expect((await app.inject({ method: "GET", url: "/api/v1/studio/runs/run.one/workspace", headers: base })).statusCode).toBe(401);
  }, 60_000);
});

describe("workspace projection of untrusted state", () => {
  const artifact = (name: string, content = "x") => ({ schemaVersion: 1, name, contentType: "text/markdown", content });
  const project = (workspace: unknown, written: unknown = workspace) => projectWorkspace(
    { runId: "run.x", executionSnapshot: { stateSnapshot: { values: { workspace } } }, executionHistory: [{ step: 1, stateRevisionAfter: 1 }] } as never,
    [{ nodeId: "producer", step: 1, attempt: 1, completedAt: "2026-01-01T00:00:00.000Z", outcome: { kind: "success", statePatch: { workspace: written } } }] as never,
  )!;
  const space = (artifacts: Record<string, unknown>, runId = "run.x") => ({ schemaVersion: 1, runId, artifacts });

  it.each(HOSTILE_ARTIFACT_NAMES)("withholds the artifact name %j without echoing it", (name) => {
    const result = project(space(Object.fromEntries([[name, artifact(name)]])));
    expect(result).toEqual({ artifacts: [], withheld: [{ code: "WORKSPACE_ARTIFACT_NAME_INVALID", count: 1 }] });
  });

  it("accepts any safe file name, but not more than eight files", () => {
    const names = Array.from({ length: 9 }, (_, index) => `note-${index}.md`);
    const result = project(space(Object.fromEntries(names.map((name) => [name, artifact(name)]))));
    expect(result.artifacts.map((item) => item.name)).toEqual(names.slice(0, 8));
    expect(result.withheld).toEqual([{ code: "WORKSPACE_TOO_MANY_ARTIFACTS", count: 1 }]);
  });

  it("withholds oversized, mistyped, foreign and unattributed content", () => {
    const code = (result: ReturnType<typeof project>) => [result.artifacts.length, result.withheld[0]?.code];
    expect(code(project(space({ "brief.md": artifact("brief.md", "x".repeat(32 * 1024 + 1)) })))).toEqual([0, "WORKSPACE_ARTIFACT_TOO_LARGE"]);
    expect(code(project(space({ "brief.md": { ...artifact("brief.md"), contentType: "text/html" } })))).toEqual([0, "WORKSPACE_ARTIFACT_INVALID"]);
    expect(code(project(space({ "brief.md": artifact("brief.md") }, "run.other")))).toEqual([0, "WORKSPACE_CROSS_RUN_REFUSED"]);
    expect(code(project("nope"))).toEqual([0, "WORKSPACE_INVALID"]);
    expect(code(project(space({ "brief.md": artifact("brief.md", "changed") }), space({ "brief.md": artifact("brief.md") })))).toEqual([0, "WORKSPACE_ARTIFACT_UNATTRIBUTED"]);
  });
});
