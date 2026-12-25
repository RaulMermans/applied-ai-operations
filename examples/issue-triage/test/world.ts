import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../apps/control-plane/src/app.js";
import { buildRemoteApprovalApp } from "../../../apps/control-plane/src/remote/listener.js";
import { createRemoteApprovals } from "../../../apps/control-plane/src/remote/service.js";
import { createStudioOperationRuntime } from "../../../apps/control-plane/src/studio/operations.js";
import { createProjectInspectionSource, createProjectStudioAggregation, createStudioHost } from "../../../apps/control-plane/src/studio/project-source.js";
import { createStudioSessionStore } from "../../../apps/control-plane/src/studio/session.js";
import { TOKEN, startGitHubDouble, type GitHubDouble } from "../../../packages/integration-github-issues/test/double.js";
import { chat, startModelDouble, startWebhookDouble } from "../../account-qualification/test/doubles.js";

const source = join(process.cwd(), "examples/issue-triage");
const base = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", "content-type": "application/json" };
const publicOrigin = "https://approvals.example.test";
export const DRAFT = { priority: "p1", labels: ["bug"], rationale: "Checkout is broken.", commentBody: "Thanks for the report.\n\nWhich version do you use?" };
export const answer = (draft: unknown) => ({ status: 200, body: chat(JSON.stringify(draft)) });

/** The real project, the real Studio routes, and the real HTTP adapters, pointed at local doubles. One process, no database, no sign-in provider. */
export async function openWorld(mode: "fixture" | "live" = "live", over: Record<string, string> = {}) {
  if (!existsSync(join(source, "dist/requester-host.js"))) throw new Error("Build examples/issue-triage before this proof.");
  const savedEnv = { ...process.env };
  const root = mkdtempSync(join(tmpdir(), "aao-triage-"));
  for (const item of ["aao.project.json", "workflows", "examples", "dist", "package.json"]) cpSync(join(source, item), join(root, item), { recursive: true });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir");
  const [github, model, hook]: [GitHubDouble, Awaited<ReturnType<typeof startModelDouble>>, Awaited<ReturnType<typeof startWebhookDouble>>] = await Promise.all([startGitHubDouble(), startModelDouble(), startWebhookDouble()]);
  model.state.next = answer(DRAFT);
  Object.assign(process.env, mode === "fixture" ? { AAO_EXECUTION_MODE: "fixture", AAO_FIXTURE_GITHUB_STATE: join(root, ".aao/github.json") } : {
    AAO_EXECUTION_MODE: "live", AAO_GITHUB_API_URL: github.url, AAO_GITHUB_TOKEN: TOKEN, AAO_GITHUB_ALLOWED_REPOSITORIES: "acme/widgets", AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: model.url, AAO_OLLAMA_MODEL: "double", ...over,
  });

  const operations = await createStudioOperationRuntime(root);
  if (!operations.capability.enabled) throw new Error(`Studio cannot execute: ${JSON.stringify(operations.capability)}`);
  const remote = createRemoteApprovals({ config: { tokenSecret: "t".repeat(32), publicOrigin, port: 4100, ttlMinutes: 60, webhookUrl: hook.url, format: "webhook", webhookSecret: "w".repeat(32) }, operations, studio: createProjectStudioAggregation(root), studioUrl: `${base.origin}/studio` });
  const remoteApp = buildRemoteApprovalApp(remote);
  const inspectionSource = createProjectInspectionSource(root);
  const sessions = createStudioSessionStore();
  const studio: FastifyInstance = buildApp({ inspectionSource, studio: createStudioHost({ mode: "project", projectRoot: root, inspectionSource, operations, remote, allowedOrigin: base.origin }), studioSessions: sessions });
  const login = async (id: string, authority: "execute" | "review", hostEntry: string) => {
    const token = randomBytes(16).toString("hex");
    sessions.addCredential({ token, oneTime: false, identity: { principal: { id, type: "user" }, authority, hostEntry } });
    const response = await studio.inject({ method: "POST", url: "/api/v1/studio/session", headers: base, payload: { token } });
    return { ...base, cookie: String(response.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": response.json().csrfToken as string };
  };
  const requester = await login("demo.triager", "execute", "dist/requester-host.js");
  const reviewer = await login("demo.maintainer", "review", "dist/reviewer-host.js");
  const get = async (path: string) => (await studio.inject({ method: "GET", url: `/api/v1/studio${path}`, headers: requester })).json();
  const post = (path: string, payload: unknown = {}, headers = requester) => studio.inject({ method: "POST", url: `/api/v1/studio${path}`, headers, payload: payload as object });

  return {
    root, github, model: model.state, hook: hook.state, get, post, reviewer,
    outbox: async (runId: string) => (await get(`/runs/${runId}`)).outbox[0],
    status: async (runId: string) => (await get(`/runs/${runId}`)).summary.status as string,
    /** Starts a Run and brings it to its Approval. */
    async start(runId: string, workflowId = "issue-triage", issueNumber = 7) {
      const started = (await post(`/workflows/${workflowId}/runs`, { runId, input: { owner: "acme", repo: "widgets", issueNumber } })).json();
      if (started.status !== "WAITING_FOR_APPROVAL") throw new Error(`Not waiting: ${JSON.stringify(started)}`);
      const { approvalId, requestFingerprint } = (await get(`/runs/${runId}`)).durable.wait as { approvalId: string; requestFingerprint: string };
      return { runId, approvalId, fingerprint: requestFingerprint, resolve: (payload: object, headers = reviewer) => post(`/approvals/${approvalId}/resolve`, { expectedFingerprint: requestFingerprint, ...payload }, headers), edit: (changes: object[], reason = "Better.") => post(`/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint: requestFingerprint, reason, changes }, reviewer) };
    },
    remoteDecision: (action: "approve" | "reject", reason?: string) => {
      const { links } = JSON.parse(hook.state.received.at(-1)!.body) as { links: Record<string, string> };
      return remoteApp.inject({ method: "POST", url: "/api/v1/remote/decision", headers: { host: "approvals.example.test", origin: publicOrigin, "content-type": "application/json" }, payload: { token: links[action]!.split("#")[1], ...(reason ? { reason } : {}) } });
    },
    async close() {
      await Promise.all([studio.close(), remoteApp.close(), github.stop(), model.close(), hook.close()]);
      rmSync(root, { recursive: true, force: true });
      for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
      Object.assign(process.env, savedEnv);
    },
  };
}
export type World = Awaited<ReturnType<typeof openWorld>>;
