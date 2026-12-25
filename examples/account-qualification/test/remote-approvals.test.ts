import { createHmac, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../apps/control-plane/src/app.js";
import { loadRemoteApprovalConfig, type RemoteApprovalConfig } from "../../../apps/control-plane/src/remote/config.js";
import { buildRemoteApprovalApp } from "../../../apps/control-plane/src/remote/listener.js";
import { createRemoteApprovals } from "../../../apps/control-plane/src/remote/service.js";
import { signRemoteToken, type RemoteApprovalClaims } from "../../../apps/control-plane/src/remote/token.js";
import { createStudioOperationRuntime } from "../../../apps/control-plane/src/studio/operations.js";
import { createProjectInspectionSource, createProjectStudioAggregation, createStudioHost } from "../../../apps/control-plane/src/studio/project-source.js";
import { createStudioSessionStore } from "../../../apps/control-plane/src/studio/session.js";
import { GOOD_ASSESSMENT, chat, startEspoDouble, startModelDouble, startWebhookDouble } from "./doubles.js";

const source = join(process.cwd(), "examples/account-qualification");
const base = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", "content-type": "application/json" };
const publicOrigin = "https://approvals.example.test";
const outside = { host: "approvals.example.test", origin: publicOrigin, "content-type": "application/json" };
const savedEnv = { ...process.env };
const tokenSecret = "t".repeat(32);
const webhookSecret = "w".repeat(32);

let root: string;
let studio: FastifyInstance;
let remoteApp: FastifyInstance;
let operations: Awaited<ReturnType<typeof createStudioOperationRuntime>>;
let requester: Record<string, string>;
let reviewer: Record<string, string>;
let offset = 0;
let espo: Awaited<ReturnType<typeof startEspoDouble>>;
let model: Awaited<ReturnType<typeof startModelDouble>>;
let hook: Awaited<ReturnType<typeof startWebhookDouble>>;

/** Builds the whole control plane again, as a restarted process would. */
async function boot(over: Partial<RemoteApprovalConfig> = {}) {
  await studio?.close();
  await remoteApp?.close();
  operations = await createStudioOperationRuntime(root);
  expect(operations.capability.enabled).toBe(true);
  const config: RemoteApprovalConfig = { tokenSecret, publicOrigin, port: 4100, ttlMinutes: 60, webhookUrl: hook.url, format: "webhook", webhookSecret, ...over };
  const remote = createRemoteApprovals({ config, operations, studio: createProjectStudioAggregation(root), studioUrl: `${base.origin}/studio`, now: () => Date.now() + offset });
  remoteApp = buildRemoteApprovalApp(remote);
  const inspectionSource = createProjectInspectionSource(root);
  const sessions = createStudioSessionStore();
  studio = buildApp({ inspectionSource, studio: createStudioHost({ mode: "project", projectRoot: root, inspectionSource, operations, remote, allowedOrigin: base.origin }), studioSessions: sessions });
  const login = async (id: string, authority: "execute" | "review", hostEntry: string) => {
    const token = randomBytes(16).toString("hex");
    sessions.addCredential({ token, oneTime: false, identity: { principal: { id, type: "user" }, authority, hostEntry } });
    const response = await studio.inject({ method: "POST", url: "/api/v1/studio/session", headers: base, payload: { token } });
    return { ...base, cookie: String(response.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": response.json().csrfToken as string };
  };
  requester = await login("demo.analyst", "execute", "dist/requester-host.js");
  reviewer = await login("demo.manager", "review", "dist/reviewer-host.js");
}
const get = async (path: string) => (await studio.inject({ method: "GET", url: `/api/v1/studio${path}`, headers: requester })).json();
const post = (path: string, headers = requester, payload: unknown = {}) => studio.inject({ method: "POST", url: `/api/v1/studio${path}`, headers, payload: payload as object });
const remotePost = (path: string, payload: unknown, headers: Record<string, string> = outside) => remoteApp.inject({ method: "POST", url: `/api/v1/remote/${path}`, headers, payload: payload as object });
const decide = (token: string, reason?: string) => remotePost("decision", { token, ...(reason ? { reason } : {}) });
const tokenOf = (link: string) => link.split("#")[1]!;

interface Request { runId: string; approvalId: string; payloadDigest: string; links: { approve: string; reject: string; studio: string }; callback: { approveToken: string; rejectToken: string }; summary: string }
const lastRequest = () => JSON.parse(hook.state.received.at(-1)!.body) as Request;
const start = async (runId: string, workflowId = "account-qualification-auto-resume") => {
  expect((await post(`/workflows/${workflowId}/runs`, requester, { runId, input: { accountId: "acc001" } })).json().status).toBe("WAITING_FOR_APPROVAL");
  return lastRequest();
};
const outboxOf = async (runId: string) => (await get(`/runs/${runId}`)).outbox[0];
const mint = (request: Request, over: Partial<RemoteApprovalClaims> = {}, secret = tokenSecret) => {
  const now = Date.now() + offset;
  return signRemoteToken(secret, { runId: request.runId, approvalId: request.approvalId, reviewerId: "demo.manager", payloadDigest: request.payloadDigest, action: "approve", channel: "remote-link", iat: now, exp: now + 60_000, ...over }).token;
};
const expectUntouched = async (request: Request) => {
  expect((await get(`/approvals/${request.approvalId}`)).approval.status).toBe("pending");
  expect(espo.state.puts).toBe(0);
};
/** Everything on disk and in Studio must stay free of usable tokens and secrets. */
const storedText = () => {
  const walk = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(directory, entry.name)) : [`${entry.name}\n${readFileSync(join(directory, entry.name), "utf8")}`]));
  return walk(join(root, ".aao")).join("\n");
};

beforeEach(async () => {
  if (!existsSync(join(source, "dist/requester-host.js"))) throw new Error("Build examples/account-qualification before this proof.");
  root = mkdtempSync(join(tmpdir(), "aao-remote-"));
  for (const item of ["aao.project.json", "workflows", "dist", "package.json"]) cpSync(join(source, item), join(root, item), { recursive: true });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir");
  [espo, model, hook] = await Promise.all([startEspoDouble(), startModelDouble(), startWebhookDouble()]);
  offset = 0;
  // The real HTTP adapters, pointed at local doubles.
  Object.assign(process.env, { AAO_EXECUTION_MODE: "live", AAO_ESPOCRM_BASE_URL: espo.url, AAO_ESPOCRM_API_KEY: "test-key", AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: "acc001", AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: model.url, AAO_OLLAMA_MODEL: "double" });
  await boot();
});
afterEach(async () => {
  await Promise.all([studio.close(), remoteApp.close(), espo.close(), model.close(), hook.close()]);
  rmSync(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

describe("remote approval request", () => {
  it("sends one signed request with the case, the change, and working links, and stores no token", async () => {
    const request = await start("run.sent");
    expect(hook.state.received).toHaveLength(1);
    const { headers, body } = hook.state.received[0]!;
    const [, timestamp, signature] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(headers["x-aao-signature"]))!;
    expect(createHmac("sha256", webhookSecret).update(`${timestamp}.${body}`).digest("hex")).toBe(signature);
    expect(request).toMatchObject({ type: "aao.approval.requested", reviewerId: "demo.manager", requestedBy: "demo.analyst", change: { operation: "espocrm.account.apply_qualification", before: "Customer", after: "Partner" }, links: { studio: `http://127.0.0.1:4000/studio#/approvals/${encodeURIComponent(request.approvalId)}` } });
    expect(request.summary).toContain("# Case brief: Northwind Labs");

    const outbox = await outboxOf("run.sent");
    expect(outbox).toMatchObject({ status: "pending", autoResume: true, remote: { status: "sent", reviewerId: "demo.manager" } });
    const visible = storedText() + JSON.stringify(await get("/runs/run.sent")) + JSON.stringify(await get(`/approvals/${request.approvalId}`));
    for (const secret of [tokenOf(request.links.approve), tokenOf(request.links.reject), request.callback.approveToken, tokenSecret, webhookSecret, "SECRETPATH", "aao1."]) expect(visible).not.toContain(secret);
  });

  it("keeps the Run waiting when delivery fails, and sends fresh links on request", async () => {
    hook.state.status = 500;
    const first = await start("run.undelivered");
    expect((await outboxOf("run.undelivered")).remote.status).toBe("failed");
    hook.state.status = 200;
    expect((await post(`/approvals/${first.approvalId}/request-remote`, reviewer)).statusCode).toBe(403);
    const again = await post(`/approvals/${first.approvalId}/request-remote`);
    expect(again.json()).toMatchObject({ status: "sent" });
    expect(again.body).not.toContain("aao1.");
    expect((await decide(tokenOf(lastRequest().links.approve))).json().status).toBe("approved");
    expect((await post(`/approvals/${first.approvalId}/request-remote`)).statusCode).toBe(409);
  });

  it("formats a Slack message with link buttons and inert case text", async () => {
    espo.state.account.name = "<!channel> <https://evil.example|click>";
    await boot({ format: "slack" });
    expect((await post("/workflows/account-qualification/runs", requester, { runId: "run.slack", input: { accountId: "acc001" } })).json().status).toBe("WAITING_FOR_APPROVAL");
    const message = JSON.parse(hook.state.received[0]!.body) as { text: string; blocks: { type: string; text?: { type: string; text: string }; elements?: { url: string; text: { text: string } }[] }[] };
    expect(message.text).not.toContain("evil");
    expect(JSON.stringify(message)).toContain("<!channel>");
    expect(JSON.stringify(message)).not.toContain('"mrkdwn"');
    const [approve, reject, edit] = message.blocks.find((block) => block.type === "actions")!.elements!;
    expect([approve!.text.text, reject!.text.text, edit!.text.text]).toEqual(["Review and approve", "Review and reject", "Edit in Studio"]);
    expect((await decide(tokenOf(reject!.url), "Wrong account.")).json().status).toBe("rejected");
  });
});

describe("remote decision", () => {
  it("approves, continues the Run, and records approver, channel, and resumer separately", async () => {
    const request = await start("run.approve");
    const token = tokenOf(request.links.approve);
    const page = await remoteApp.inject({ method: "GET", url: "/approve", headers: { host: outside.host, "sec-fetch-site": "cross-site" } });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(page.headers["content-security-policy"]).not.toContain("unsafe");
    const preview = await remotePost("preview", { token });
    expect(preview.json()).toMatchObject({ action: "approve", reviewerId: "demo.manager", change: { before: "Customer", after: "Partner" } });
    // Opening the link decided nothing.
    await expectUntouched(request);

    const decided = await decide(token);
    expect(decided.json()).toMatchObject({ status: "approved", message: expect.stringContaining("the change was applied") });
    expect(espo.state).toMatchObject({ puts: 1, applied: 1, account: { type: "Partner", versionNumber: 5 } });
    const outbox = await outboxOf("run.approve");
    expect(outbox).toMatchObject({ status: "approved", evidence: "verified", decidedBy: "demo.manager", channel: "remote-link", resumed: { trigger: "approval", by: "aao.auto-resume" }, retries: [] });
    expect(storedText()).toMatch(/"method":\s*"hmac-sha256"/);
    // Requester and reviewer hosts write one chain, and neither loses an event to the other.
    expect((await get("/audit?runId=run.approve")).events.map((event: { type: string }) => event.type)).toEqual(["tool.access.allowed", "tool.access.allowed", "approval.requested", "approval.resolved", "run.resumed", "tool.access.allowed"]);
    expect((await remotePost("preview", { token })).statusCode).toBe(409);
  });

  it("records a machine callback as its own channel, and leaves a manual Workflow waiting for its requester", async () => {
    const request = await start("run.manual", "account-qualification");
    expect((await decide(request.callback.approveToken)).json()).toMatchObject({ status: "approved", message: expect.stringContaining("The requester continues") });
    expect(espo.state.puts).toBe(0);
    expect(await outboxOf("run.manual")).toMatchObject({ channel: "remote-webhook", autoResume: false });
    expect((await post("/runs/run.manual/resume")).json().status).toBe("COMPLETED");
    expect(await outboxOf("run.manual")).toMatchObject({ resumed: { trigger: "manual", by: "demo.analyst" } });
  });

  it("needs a reason to reject, and does not use the link up without one", async () => {
    const request = await start("run.reject");
    const token = tokenOf(request.links.reject);
    expect((await decide(token)).statusCode).toBe(422);
    expect((await remotePost("decision", { token, reason: "x".repeat(1_001) })).statusCode).toBe(422);
    expect((await decide(token, "Not a partner.")).json().status).toBe("rejected");
    expect((await decide(tokenOf(request.links.approve))).statusCode).toBe(409);
    expect(await outboxOf("run.reject")).toMatchObject({ status: "rejected", reason: "Not a partner.", channel: "remote-link" });
    expect(espo.state.puts).toBe(0);
  });

  it("allows one decision and one write under concurrent callbacks", async () => {
    const request = await start("run.race");
    const token = tokenOf(request.links.approve);
    const responses = await Promise.all([decide(token), decide(token), decide(request.callback.approveToken), decide(tokenOf(request.links.reject), "No."), post(`/approvals/${request.approvalId}/resolve`, reviewer, { decision: "approved", expectedFingerprint: request.payloadDigest }), decide(token)]);
    expect(responses.filter((item) => item.statusCode === 200)).toHaveLength(1);
    expect(responses.filter((item) => item.statusCode !== 200).map((item) => item.statusCode)).toEqual([409, 409, 409, 409, 409]);
    expect(espo.state.applied).toBeLessThanOrEqual(1);
    await post("/runs/run.race/resume");
    expect(espo.state.puts).toBeLessThanOrEqual(1);
  });

  it("refuses a used link after a restart", async () => {
    const request = await start("run.restart", "account-qualification");
    const token = tokenOf(request.links.approve);
    expect((await decide(token)).statusCode).toBe(200);
    await boot();
    expect((await decide(token)).json().error.code).toBe("REMOTE_APPROVAL_USED");
  });
});

describe("remote refusal", () => {
  it("refuses forged, altered, and malformed tokens without revealing why", async () => {
    const request = await start("run.forged");
    const token = tokenOf(request.links.approve);
    const [prefix, body, signature] = token.split(".") as [string, string, string];
    const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as Record<string, unknown>;
    const altered = (over: object) => `${prefix}.${Buffer.from(JSON.stringify({ ...claims, ...over })).toString("base64url")}.${signature}`;
    const bad: unknown[] = [mint(request, {}, "x".repeat(32)), altered({ payloadDigest: "a".repeat(64) }), altered({ reviewerId: "demo.analyst" }), altered({ exp: 9_999_999_999_999 }), altered({ action: "reject" }), `${prefix}.${body}.`, `${prefix}.${body}`, `${body}.${signature}`, "", null, 7, {}, "x".repeat(5_000)];
    for (const value of bad) {
      const response = await remotePost("decision", { token: value });
      expect([response.statusCode, response.json().error]).toEqual([401, { code: "REMOTE_APPROVAL_INVALID", message: "This link is not valid. Nothing was done." }]);
    }
    await expectUntouched(request);
    expect((await decide(token)).statusCode).toBe(200);
  });

  it("refuses an expired link", async () => {
    const request = await start("run.expired");
    offset = 61 * 60_000;
    for (const path of ["preview", "decision"]) expect((await remotePost(path, { token: tokenOf(request.links.approve) })).statusCode).toBe(410);
    offset = 0;
    await expectUntouched(request);
  });

  it("applies the same reviewer rules as Studio, even to a correctly signed link", async () => {
    const request = await start("run.identity");
    for (const reviewerId of ["demo.analyst", "demo.outsider"]) expect((await decide(mint(request, { reviewerId }))).statusCode).toBe(403);
    // Past the link check, the canonical decision path refuses the requester too.
    await expect(operations.resolveApproval({ principal: { id: "demo.analyst", type: "user" }, authority: "review", hostEntry: "dist/reviewer-host.js" }, { approvalId: request.approvalId, decision: "approved", expectedFingerprint: request.payloadDigest }, { channel: "remote-link" })).rejects.toMatchObject({ code: "STUDIO_FORBIDDEN" });
    await expectUntouched(request);
  });

  it("refuses self-approval when the reviewer host is the requester", async () => {
    writeFileSync(join(root, "aao.project.json"), readFileSync(join(root, "aao.project.json"), "utf8").replace("dist/reviewer-host.js", "dist/requester-host.js"));
    await boot();
    const request = await start("run.self");
    const response = await decide(mint(request, { reviewerId: "demo.analyst" }));
    expect([response.statusCode, response.json().error.code]).toEqual([403, "APPROVAL_RESOLVER_NOT_ELIGIBLE"]);
    await expectUntouched(request);
    expect(storedText()).toContain("approval.resolution_denied");
  });

  it("refuses a digest, Run, or Approval that does not match the live record", async () => {
    const request = await start("run.stale");
    for (const over of [{ payloadDigest: "a".repeat(64) }, { runId: "run.other" }, { approvalId: "approval.unknown" }]) expect((await decide(mint(request, over))).statusCode).toBe(409);
    await expectUntouched(request);
  });

  it("serves only its own resources, on its own host, without leaking internals", async () => {
    const request = await start("run.surface");
    const token = tokenOf(request.links.approve);
    for (const headers of [{ ...outside, host: "127.0.0.1:4100" }, { ...outside, host: "evil.example" }, { ...outside, origin: "https://evil.example" }, { ...outside, origin: "null" }, { ...outside, "sec-fetch-site": "cross-site" }]) expect((await remotePost("decision", { token }, headers)).statusCode).toBe(403);
    for (const url of ["/", "/studio", "/api/v1/studio/session", "/api/v1/inspection/runs", "/health/live", "/api/v1/remote/decision"]) expect((await remoteApp.inject({ method: "GET", url, headers: { host: outside.host } })).statusCode).toBe(404);
    const malformed = await remoteApp.inject({ method: "POST", url: "/api/v1/remote/decision", headers: outside, payload: "{oops" });
    expect([malformed.statusCode, malformed.json().error.message]).toEqual([400, "The request could not be read."]);
    expect((await remoteApp.inject({ method: "POST", url: "/api/v1/remote/decision", headers: { ...outside, "content-type": "text/plain" }, payload: token })).statusCode).toBe(415);
    expect((await remotePost("decision", { token, reason: "x".repeat(20_000) })).statusCode).toBe(413);
    // Studio itself never accepts a link.
    expect((await post("/session", { ...base }, { token })).statusCode).toBe(401);
    await expectUntouched(request);
  });
});

describe("CRM failure after approval", () => {
  const approve = async (runId: string) => {
    const request = await start(runId);
    const edited = await post(`/approvals/${request.approvalId}/edit-and-approve`, reviewer, { expectedFingerprint: request.payloadDigest, reason: "Reseller contract.", changes: [{ path: "arguments.newType", value: "Reseller" }] });
    expect(edited.statusCode).toBe(200);
    return edited.json() as { status: string; resumed: { status: string; failureCode: string } };
  };
  const expectApprovalKept = async (runId: string) => {
    const detail = await get(`/runs/${runId}`);
    expect(detail.durable.status).toBe("FAILED");
    expect(detail.outbox).toHaveLength(1);
    expect(detail.outbox[0]).toMatchObject({ status: "approved", evidence: "verified", channel: "studio", approved: { arguments: { newType: "Reseller" } } });
  };

  it.each([
    ["429", { status: 429 }, "RATE_LIMITED"],
    ["400", { status: 400 }, "PROVIDER_REJECTED"],
  ])("keeps the edited approval after HTTP %s and retries it once, on request", async (_name, reply, reason) => {
    espo.state.nextPuts = [reply];
    expect(await approve("run.refused")).toMatchObject({ status: "approved", resumed: { status: "FAILED" } });
    await expectApprovalKept("run.refused");
    expect((await get("/runs/run.refused")).durable.externalActions[0].outcome).toEqual({ status: "provider_rejected", reasonCode: reason });
    expect((await post("/runs/run.refused/retry-external", reviewer)).statusCode).toBe(403);
    // An ordinary resume never repeats the write.
    await post("/runs/run.refused/resume");
    expect(espo.state.puts).toBe(1);
    expect((await post("/runs/run.refused/retry-external")).json().status).toBe("COMPLETED");
    expect(espo.state).toMatchObject({ applied: 1, account: { type: "Reseller" } });
    expect((await outboxOf("run.refused")).retries).toMatchObject([{ retry: 1, by: "demo.analyst", basis: "provider_rejected" }]);
    await post("/runs/run.refused/retry-external");
    expect(espo.state).toMatchObject({ puts: 2, applied: 1 });
  });

  it.each([
    ["503 without a write", { status: 503 }, 2, "verified_not_applied"],
    ["503 after the write landed", { status: 503, applyFirst: true }, 1, "verified_applied"],
    ["a dropped connection after the write landed", { status: 0, applyFirst: true, hangUp: true }, 1, "verified_applied"],
  ])("checks the CRM before a retry: %s", async (_name, reply, puts, basis) => {
    espo.state.nextPuts = [reply];
    await approve("run.unknown");
    await expectApprovalKept("run.unknown");
    expect((await post("/runs/run.unknown/retry-external")).json().status).toBe("COMPLETED");
    expect(espo.state).toMatchObject({ puts, applied: 1, account: { type: "Reseller", versionNumber: 5 } });
    expect((await outboxOf("run.unknown")).retries).toMatchObject([{ basis }]);
  });

  it("stays blocked when the CRM cannot be read or the record moved", async () => {
    espo.state.nextPuts = [{ status: 503 }];
    await approve("run.blocked");
    espo.state.nextGets = [{ status: 503 }];
    const unread = await post("/runs/run.blocked/retry-external");
    expect([unread.statusCode, unread.json().error.code]).toEqual([409, "DURABILITY_RETRY_OUTCOME_UNKNOWN"]);
    espo.state.account = { ...espo.state.account, versionNumber: 9 };
    expect((await post("/runs/run.blocked/retry-external")).statusCode).toBe(409);
    expect(espo.state.puts).toBe(1);
    await expectApprovalKept("run.blocked");
  });

  it("does not overwrite a change someone else made", async () => {
    const request = await start("run.conflict");
    espo.state.account = { ...espo.state.account, versionNumber: 5 };
    expect((await decide(tokenOf(request.links.approve))).json()).toMatchObject({ status: "approved", message: expect.stringContaining("not confirmed") });
    const retry = await post("/runs/run.conflict/retry-external");
    expect([retry.statusCode, retry.json().error.code]).toEqual([409, "DURABILITY_RETRY_TARGET_CHANGED"]);
    expect(espo.state).toMatchObject({ applied: 0, account: { type: "Customer" } });
  });

  it("writes once when a retry is clicked several times at once", async () => {
    espo.state.nextPuts = [{ status: 429 }];
    await approve("run.clicks");
    await Promise.all([1, 2, 3, 4].map(() => post("/runs/run.clicks/retry-external")));
    expect(espo.state).toMatchObject({ puts: 2, applied: 1 });
    expect((await get("/runs/run.clicks")).durable.status).toBe("COMPLETED");
  });
});

describe("model failure", () => {
  it.each([
    ["is not JSON", { status: 200, body: chat("I think you should update it.") }],
    ["is truncated JSON", { status: 200, body: chat('{"decision":"update"') }],
    ["misses fields", { status: 200, body: chat('{"decision":"update"}') }],
    ["has an extra field", { status: 200, body: chat(JSON.stringify({ ...GOOD_ASSESSMENT, tool: "crm.delete" })) }],
    ["has a type outside the policy", { status: 200, body: chat(JSON.stringify({ ...GOOD_ASSESSMENT, qualificationType: "Administrator" })) }],
    ["has a wrong value type", { status: 200, body: chat(JSON.stringify({ ...GOOD_ASSESSMENT, groundedFieldNames: "all" })) }],
    ["is an empty message", { status: 200, body: chat("") }],
    ["is not an Ollama response", { status: 200, body: "<html>" }],
    ["is rate limited", { status: 429 }],
    ["is unavailable", { status: 503 }],
    ["drops the connection", { status: 0, hangUp: true }],
  ])("creates no proposal when the model output %s", async (_name, reply) => {
    model.state.next = reply;
    const result = (await post("/workflows/account-qualification-auto-resume/runs", requester, { runId: "run.model", input: { accountId: "acc001" } })).json();
    expect(result.status).toBe("FAILED");
    expect(result.failureCode).toEqual(expect.any(String));
    const detail = await get("/runs/run.model");
    expect(detail.outbox).toEqual([]);
    expect(detail.durable.externalActions ?? []).toEqual([]);
    expect((await get("/approvals")).approvals).toEqual([]);
    expect(hook.state.received).toEqual([]);
    expect(espo.state.puts).toBe(0);
  });

  it("treats an update to the current value as no change", async () => {
    model.state.next = { status: 200, body: chat(JSON.stringify({ ...GOOD_ASSESSMENT, qualificationType: espo.state.account.type })) };
    await post("/workflows/account-qualification-auto-resume/runs", requester, { runId: "run.noop", input: { accountId: "acc001" } });
    expect((await get("/runs/run.noop")).outbox[0].proposed.arguments).toMatchObject({ mode: "abstain", newType: espo.state.account.type });
    expect(espo.state.puts).toBe(0);
  });

  it("asks the model for the exact schema and never sends it a credential", async () => {
    await start("run.schema");
    expect(model.state.requests[0]).toMatchObject({ format: { type: "object", additionalProperties: false } });
    expect(JSON.stringify(model.state.requests)).not.toContain("test-key");
  });
});

describe("remote configuration", () => {
  const valid = { AAO_REMOTE_APPROVAL_PUBLIC_URL: publicOrigin, AAO_REMOTE_APPROVAL_SECRET: tokenSecret, AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: webhookSecret, AAO_REMOTE_APPROVAL_WEBHOOK_URL: "https://hooks.example.test/x" };
  it("is off by default and refuses an unsafe setup", () => {
    expect(loadRemoteApprovalConfig({})).toBeUndefined();
    expect(loadRemoteApprovalConfig(valid)).toMatchObject({ ttlMinutes: 60, port: 4100, format: "webhook" });
    expect(loadRemoteApprovalConfig({ ...valid, AAO_REMOTE_APPROVAL_FORMAT: "slack", AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: "" })).toMatchObject({ format: "slack" });
    for (const over of [{ AAO_REMOTE_APPROVAL_SECRET: "short" }, { AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: tokenSecret }, { AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: "" }, { AAO_REMOTE_APPROVAL_PUBLIC_URL: "http://approvals.example.test" }, { AAO_REMOTE_APPROVAL_PUBLIC_URL: `${publicOrigin}/path` }, { AAO_REMOTE_APPROVAL_WEBHOOK_URL: "http://hooks.example.test" }, { AAO_REMOTE_APPROVAL_WEBHOOK_URL: "https://user:pass@hooks.example.test" }, { AAO_REMOTE_APPROVAL_TTL_MINUTES: "1441" }, { AAO_REMOTE_APPROVAL_TTL_MINUTES: "0" }, { AAO_REMOTE_APPROVAL_FORMAT: "email" }, { AAO_REMOTE_APPROVAL_PORT: "x" }]) {
      expect(() => loadRemoteApprovalConfig({ ...valid, ...over })).toThrow(/Remote approvals are misconfigured/);
    }
  });
});
