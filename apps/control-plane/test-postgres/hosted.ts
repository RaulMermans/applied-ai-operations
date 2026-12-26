import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inject } from "vitest";
import { createPostgresTenancy } from "@aao/durability-postgres";
import { startGitHubDouble } from "../../../packages/integration-github-issues/test/double.js";
import { startEspoDouble, startModelDouble, startWebhookDouble } from "../../../examples/account-qualification/test/doubles.js";
import { Program, TRIAGE_DRAFT, copyProject, freePort, modelAnswer, repositoryFile, until, type ProjectName } from "../../worker/test-postgres/harness.js";
import { CLIENT, startIdentityProvider } from "./idp.js";

export { until };
export const AUTO = "account-qualification-auto-resume";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Reply { status: number; body: Json; text: string; headers: Headers }
export interface RemoteRequest { runId: string; approvalId: string; payloadDigest: string; reviewerId: string; requestedBy: string; tenant?: { id: string }; callback?: unknown; links: { approve: string; reject: string } }

export type TenantName = "acme" | "globex" | "initech";
const REPOSITORIES: Record<TenantName, string> = { acme: "acme/widgets", globex: "globex/gears", initech: "initech/reports" };
/** One double of a kind for each tenant. */
const each = async <T>(tenants: readonly TenantName[], make: (tenant: TenantName) => Promise<T>) => Object.fromEntries(await Promise.all(tenants.map(async (tenant) => [tenant, await make(tenant)]))) as Record<TenantName, T>;

/** A browser: it keeps cookies, does not follow redirects by itself, and sends the page's origin with a mutation. */
export class Browser {
  readonly cookies = new Map<string, string>();
  csrf = "";
  id = "";
  constructor(readonly origin: string) {}
  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const response = await fetch(new URL(path, this.origin), {
      method, redirect: "manual",
      headers: {
        ...(this.cookies.size > 0 ? { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") } : {}),
        ...(method === "GET" ? {} : { origin: this.origin, "content-type": "application/json", ...(this.csrf ? { "x-aao-studio-csrf": this.csrf } : {}) }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...rest] = cookie.split("; ");
      const index = pair!.indexOf("=");
      if (rest.includes("Max-Age=0")) this.cookies.delete(pair!.slice(0, index)); else this.cookies.set(pair!.slice(0, index), pair!.slice(index + 1));
    }
    const text = await response.text();
    let parsed: Json = {};
    try { parsed = JSON.parse(text) as Json; } catch { /* a page or nothing */ }
    return { status: response.status, body: parsed, text, headers: response.headers };
  }
  get(path: string, headers?: Record<string, string>) { return this.send("GET", path, undefined, headers); }
  studio(path: string, headers?: Record<string, string>) { return this.get(`/api/v1/studio${path}`, headers); }
  act(path: string, body: unknown = {}, headers?: Record<string, string>) { return this.send("POST", `/api/v1/studio${path}`, body, headers); }
  /** Goes to the provider and stops before the answer reaches AAO. Returns the address of that answer. */
  async leave(returnTo = "/studio"): Promise<string> {
    const start = await this.get(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    if (start.status !== 302) throw new Error(`Sign-in did not start: ${start.status} ${start.text}`);
    const provider = await fetch(start.headers.get("location")!, { redirect: "manual" });
    const back = new URL(provider.headers.get("location")!);
    return `${back.pathname}${back.search}`;
  }
}

/** A hosted installation with several tenants, real processes, real Postgres, and doubles for the provider, the target systems, and the model. */
export async function startHosted(project: ProjectName = "account-qualification", databaseUrl = inject("runtimeDatabaseUrl"), { tenants: TENANTS = ["acme", "globex"], accounts = 9 }: { tenants?: readonly TenantName[]; accounts?: number } = {}) {
  const root = copyProject("aao-hosted-", project);
  const triage = project === "issue-triage";
  const [idp, model, port] = [await startIdentityProvider(), await startModelDouble(), await freePort()];
  const origin = `http://127.0.0.1:${port}`;
  const crm = await each(TENANTS, (id) => startEspoDouble(`key-of-${id}`));
  const github = await each(TENANTS, (id) => startGitHubDouble(REPOSITORIES[id], `token-of-${id}`));
  if (triage) model.state.next = modelAnswer(TRIAGE_DRAFT);
  const hook = await each(TENANTS, () => startWebhookDouble());
  const accountIds = Array.from({ length: accounts }, (_, index) => `acc${String(index + 1).padStart(3, "0")}`);
  for (const name of TENANTS) for (const id of accountIds.slice(1)) crm[name].state.others[id] = { ...crm[name].state.account, id };
  const roles = Object.fromEntries(["viewer", "requester", "reviewer", "admin"].map((role) => [role, [`aao-${role}`]]));
  const config = {
    schemaVersion: 1, publicOrigin: origin,
    oidc: { issuer: idp.issuer, clientId: CLIENT.id, clientSecret: "TEST_OIDC_SECRET", signingAlgorithm: "RS256", tenantClaim: "org", rolesClaim: "groups" },
    tenants: TENANTS.map((id) => ({
      id, name: id.toUpperCase(), claim: `org-${id}`, roles,
      // Only one tenant agreed to the export of its corrections.
      ...(id === "acme" ? { correctionsExport: true } : {}),
      environment: Object.fromEntries(["AAO_EXECUTION_MODE", ...(triage ? ["AAO_GITHUB_API_URL", "AAO_GITHUB_TOKEN", "AAO_GITHUB_ALLOWED_REPOSITORIES"] : ["AAO_ESPOCRM_BASE_URL", "AAO_ESPOCRM_API_KEY", "AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS"]), "AAO_MODEL_PROVIDER", "AAO_OLLAMA_BASE_URL", "AAO_OLLAMA_MODEL"].map((name) => [name, `${id.toUpperCase()}_${name}`])),
      remoteApprovals: { format: "webhook", webhookUrl: `${id.toUpperCase()}_HOOK_URL`, webhookSecret: `${id.toUpperCase()}_HOOK_SECRET` },
    })),
  };
  const file = join(root, "hosted.json");
  writeFileSync(file, JSON.stringify(config));
  // The project needs this key. Only the tenants have it, never the process.
  const manifest = JSON.parse(readFileSync(join(root, "aao.project.json"), "utf8")) as { requirements: { environment: string[] } };
  manifest.requirements.environment = [triage ? "AAO_GITHUB_TOKEN" : "AAO_ESPOCRM_API_KEY"];
  writeFileSync(join(root, "aao.project.json"), JSON.stringify(manifest));
  const projectId = `project.${randomBytes(6).toString("hex")}`;
  const env: Record<string, string> = {
    PATH: process.env.PATH!, HOME: process.env.HOME!, AAO_PROJECT_ROOT: root, AAO_AUTH_MODE: "hosted-oidc", AAO_HOSTED_CONFIG: file,
    AAO_DATABASE_URL: databaseUrl, AAO_DATABASE_PROJECT_ID: projectId, AAO_AUTH_SECRET: "a".repeat(40), TEST_OIDC_SECRET: CLIENT.secret, AAO_CONTROL_PLANE_PORT: String(port),
    ...Object.fromEntries(TENANTS.flatMap((id) => Object.entries({
      AAO_EXECUTION_MODE: "live", AAO_ESPOCRM_BASE_URL: crm[id].url, AAO_ESPOCRM_API_KEY: `key-of-${id}`, AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: accountIds.join(","),
      AAO_GITHUB_API_URL: github[id].url, AAO_GITHUB_TOKEN: `token-of-${id}`, AAO_GITHUB_ALLOWED_REPOSITORIES: github[id].repository,
      AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: model.url, AAO_OLLAMA_MODEL: "double", HOOK_URL: hook[id].url, HOOK_SECRET: `hook-secret-${id}`.padEnd(32, "x"),
    }).map(([name, value]) => [`${id.toUpperCase()}_${name}`, value]))),
  };
  const running = new Set<Program>();
  const launch = (path: string, extra: Record<string, string> = {}) => {
    const program = new Program(spawn(process.execPath, [repositoryFile(path)], { cwd: root, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] }));
    running.add(program);
    return program;
  };
  const SERVER = "apps/control-plane/dist/hosted-oidc-server.js";
  const startServer = async () => {
    const program = launch(SERVER);
    await until("the hosted control plane", () => { if (program.child.exitCode !== null) throw new Error(program.output); return program.events("started").length > 0; });
    return program;
  };
  const server = await startServer();

  const tenancy = createPostgresTenancy({ connectionString: databaseUrl, projectId, poolSize: 2 });
  const person = (name: string, tenant: TenantName, ...own: string[]) => { idp.state.people[name] = { sub: `sub-${name}`, name, email: `${name}@example.test`, org: `org-${tenant}`, groups: own.map((role) => `aao-${role}`) }; };
  const signIn = async (name: string): Promise<Browser> => {
    const browser = new Browser(origin);
    idp.state.current = name;
    const answer = await browser.get(await browser.leave());
    if (answer.status !== 302) throw new Error(`${name} was not signed in: ${answer.status} ${answer.text}`);
    const session = await browser.studio("/session");
    browser.csrf = session.body.csrfToken as string;
    browser.id = (session.body.identity as { id: string }).id;
    return browser;
  };
  const backend = (tenant: TenantName) => tenancy.forTenant(tenant).backend;
  const messages = (tenant: TenantName) => hook[tenant].state.received.map((item) => JSON.parse(item.body) as RemoteRequest);
  return {
    origin, idp, crm, github, hook, model, env, root, projectId, server, tenancy, person, signIn, backend, messages, launch, startServer, accountIds, SERVER,
    async startWorker(name: string, extra: Record<string, string> = {}) {
      const worker = launch("apps/worker/dist/main.js", { AAO_WORKER_ID: name, AAO_WORKER_POLL_MS: "50", AAO_WORKER_RETRY_BASE_MS: "100", AAO_WORKER_RETRY_MAX_MS: "500", ...extra });
      await until(`worker ${name}`, () => { if (worker.child.exitCode !== null) throw new Error(worker.output); return worker.events("started").length > 0; });
      return worker;
    },
    async start(browser: Browser, accountId = "acc001"): Promise<string> {
      const started = await browser.act(`/workflows/${AUTO}/runs`, { input: { accountId } });
      if (started.status !== 200) throw new Error(`Run was not started: ${started.status} ${started.text}`);
      return started.body.runId as string;
    },
    async startIssue(browser: Browser, tenant: TenantName, issueNumber = 7): Promise<string> {
      const [owner, repo] = github[tenant].repository.split("/");
      const started = await browser.act("/workflows/issue-triage-auto-resume/runs", { input: { owner, repo, issueNumber } });
      if (started.status !== 200) throw new Error(`Run was not started: ${started.status} ${started.text}`);
      return started.body.runId as string;
    },
    status: async (tenant: TenantName, runId: string) => (await backend(tenant).store.getLatestCheckpoint(runId))?.executionSnapshot.run.status,
    /** Waits until the Run waits for its Approval, and returns what a reviewer needs to decide. */
    waiting: (tenant: TenantName, runId: string) => until(`${runId} to wait for approval`, async () => {
      const record = (await backend(tenant).snapshot()).approvals.list!().find((item) => item.runId === runId);
      return record && (await backend(tenant).queue.latest([runId])).get(runId)?.state === "done" && { approvalId: record.approvalId, expectedFingerprint: record.requestFingerprint };
    }),
    reaches: (tenant: TenantName, runId: string, status: string) => until(`${runId} to reach ${status}`, async () => (await backend(tenant).store.getLatestCheckpoint(runId))?.executionSnapshot.run.status === status),
    approval: async (tenant: TenantName, approvalId: string) => (await backend(tenant).snapshot()).approvals.get(approvalId)!,
    link: (tenant: TenantName, runId: string, reviewerId: string) => until(`the link of ${reviewerId}`, () => messages(tenant).find((item) => item.runId === runId && item.reviewerId === reviewerId)),
    async stop() {
      for (const program of running) if (program.child.exitCode === null && program.child.signalCode === null) await program.kill();
      await Promise.all([tenancy.close(), idp.close(), model.close(), ...TENANTS.flatMap((name) => [crm[name].close(), github[name].stop(), hook[name].close()])]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export type Hosted = Awaited<ReturnType<typeof startHosted>>;
export const tokenOf = (link: string): string => link.split("#")[1]!;
