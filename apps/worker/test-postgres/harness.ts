import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject } from "vitest";
import type { AuditEvent, TraceEvent } from "@aao/contracts";
import { createPostgresBackend } from "@aao/durability-postgres";
import { TOKEN, startGitHubDouble } from "../../../packages/integration-github-issues/test/double.js";
import { chat, startEspoDouble, startModelDouble, startWebhookDouble } from "../../../examples/account-qualification/test/doubles.js";

const repository = process.cwd();
export type ProjectName = "account-qualification" | "issue-triage";
const exampleOf = (project: ProjectName) => join(repository, "examples", project);
/** What the model double answers for a GitHub issue. */
export const TRIAGE_DRAFT = { priority: "p1", labels: ["bug"], rationale: "Checkout is broken.", commentBody: "Thanks for the report." };
export const modelAnswer = (output: unknown) => ({ status: 200, body: chat(JSON.stringify(output)) });
const programs = { studio: join(repository, "apps/control-plane/dist/server.js"), worker: join(repository, "apps/worker/dist/main.js") };
const publicOrigin = "https://approvals.example.test";

/** Fails at once if the process ended, with what it said. */
const alive = (program: Program): true => { if (program.child.exitCode !== null) throw new Error(`exit ${program.child.exitCode}: ${program.output}`); return true; };

export const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject);
  server.listen(0, "127.0.0.1", () => { const { port } = server.address() as AddressInfo; server.close(() => resolve(port)); });
});
export async function until<T>(what: string, read: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 25_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** A real operating-system process. `kill` is SIGKILL: no handler runs, as in a crash. */
export class Program {
  output = "";
  readonly exited: Promise<number | null>;
  constructor(readonly child: ChildProcess) {
    child.stdout!.on("data", (chunk) => { this.output += String(chunk); });
    child.stderr!.on("data", (chunk) => { this.output += String(chunk); });
    this.exited = new Promise((resolve) => { child.once("exit", (code) => resolve(code)); });
  }
  signal(signal: NodeJS.Signals) { this.child.kill(signal); }
  async kill() { this.child.kill("SIGKILL"); await this.exited; }
  events(name: string) {
    return this.output.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.event === name);
  }
}

type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Studio extends Program {
  get(path: string): Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  asRequester(path: string, payload?: unknown): Promise<Reply>;
  asReviewer(path: string, payload: unknown): Promise<Reply>;
  /** Opens a remote link's decision, as the reviewer's browser or a webhook receiver would. */
  decide(token: string, reason?: string): Promise<Reply>;
}
interface RemoteRequest { runId: string; approvalId: string; payloadDigest: string; links: { approve: string }; callback: { approveToken: string } }

/** A copy of the example project, as an operator would deploy it. */
export function copyProject(name: string, project: ProjectName = "account-qualification"): string {
  const example = exampleOf(project);
  const root = mkdtempSync(join(tmpdir(), name));
  for (const item of ["aao.project.json", "workflows", "dist", "package.json"]) cpSync(join(example, item), join(root, item), { recursive: true });
  symlinkSync(join(example, "node_modules"), join(root, "node_modules"), "dir");
  return root;
}
export const repositoryFile = (path: string): string => {
  const file = join(repository, path);
  if (!existsSync(file)) throw new Error(`Run \`pnpm build\` first. Missing: ${file}`);
  return file;
};

/** The whole stack: Postgres, a control plane process, worker processes, and HTTP doubles for the target system and the model. */
export async function startStack(accounts = 1, project: ProjectName = "account-qualification", databaseUrl = inject("databaseUrl")) {
  for (const file of [...Object.values(programs), join(exampleOf(project), "dist/requester-host.js")]) if (!existsSync(file)) throw new Error(`Run \`pnpm build\` first. Missing: ${file}`);
  const root = copyProject("aao-stack-", project);
  const [espo, github, model, hook] = await Promise.all([startEspoDouble(), startGitHubDouble(), startModelDouble(), startWebhookDouble()]);
  if (project === "issue-triage") model.state.next = modelAnswer(TRIAGE_DRAFT);
  const ids = Array.from({ length: accounts }, (_, index) => `acc${String(index + 1).padStart(3, "0")}`);
  for (const id of ids.slice(1)) espo.state.others[id] = { ...espo.state.account, id };
  const projectId = `project.${randomBytes(6).toString("hex")}`;
  const backend = createPostgresBackend({ connectionString: databaseUrl, projectId, poolSize: 3 });
  const running = new Set<Program>();

  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME,
    AAO_PROJECT_ROOT: root, AAO_DATABASE_URL: databaseUrl, AAO_DATABASE_PROJECT_ID: projectId,
    AAO_EXECUTION_MODE: "live",
    ...(project === "issue-triage"
      ? { AAO_GITHUB_API_URL: github.url, AAO_GITHUB_TOKEN: TOKEN, AAO_GITHUB_ALLOWED_REPOSITORIES: "acme/widgets" }
      : { AAO_ESPOCRM_BASE_URL: espo.url, AAO_ESPOCRM_API_KEY: "test-key", AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: ids.join(",") }),
    AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: model.url, AAO_OLLAMA_MODEL: "double",
  };
  const launch = (file: string, args: string[], extra: Record<string, string>) => {
    const program = new Program(spawn(process.execPath, [file, ...args], { cwd: root, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] }));
    running.add(program);
    return program;
  };

  async function startStudio(): Promise<Studio> {
    const [port, remotePort] = [await freePort(), await freePort()];
    const program = launch(programs.studio, ["--project", root], {
      AAO_CONTROL_PLANE_PORT: String(port), AAO_REMOTE_APPROVAL_PORT: String(remotePort), AAO_REMOTE_APPROVAL_PUBLIC_URL: publicOrigin,
      AAO_REMOTE_APPROVAL_SECRET: "t".repeat(32), AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: "w".repeat(32), AAO_REMOTE_APPROVAL_WEBHOOK_URL: hook.url,
    });
    const token = (name: string) => until(`studio ${name}\n${program.output}`, () => alive(program) && new RegExp(`AAO_STUDIO_${name}_TOKEN=(\\w+)`).exec(program.output)?.[1]);
    const origin = `http://127.0.0.1:${port}`;
    const send = async (url: string, headers: Record<string, string>, payload: unknown) => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) });
      return { status: response.status, body: await response.json() as Reply["body"], cookie: response.headers.get("set-cookie")?.split(";")[0] };
    };
    const login = async (name: string) => {
      const issued = await send(`${origin}/api/v1/studio/session`, { origin }, { token: await token(name) });
      return { origin, cookie: issued.cookie!, "x-aao-studio-csrf": issued.body.csrfToken as string };
    };
    const [requester, reviewer] = [await login("REQUESTER"), await login("REVIEWER")];
    return Object.assign(program, {
      get: async (path: string) => (await fetch(`${origin}/api/v1/studio${path}`, { headers: requester })).json() as Promise<Reply["body"]>,
      asRequester: (path: string, payload: unknown = {}) => send(`${origin}/api/v1/studio${path}`, requester, payload),
      asReviewer: (path: string, payload: unknown) => send(`${origin}/api/v1/studio${path}`, reviewer, payload),
      decide: (value: string, reason?: string) => new Promise<Reply>((resolve, reject) => {
        // `fetch` cannot set Host, and the listener answers only for its public host name.
        void import("node:http").then(({ request }) => {
          const call = request({ host: "127.0.0.1", port: remotePort, path: "/api/v1/remote/decision", method: "POST", headers: { host: new URL(publicOrigin).host, origin: publicOrigin, "content-type": "application/json" } }, (response) => {
            let text = "";
            response.on("data", (chunk) => { text += String(chunk); }).on("end", () => resolve({ status: response.statusCode!, body: JSON.parse(text) as Reply["body"] }));
          });
          call.on("error", reject).end(JSON.stringify({ token: value, ...(reason ? { reason } : {}) }));
        });
      }),
    });
  }

  async function startWorker(name: string, extra: Record<string, string> = {}): Promise<Program> {
    const program = launch(programs.worker, [], { AAO_WORKER_ID: name, AAO_WORKER_POLL_MS: "50", AAO_WORKER_RETRY_BASE_MS: "100", AAO_WORKER_RETRY_MAX_MS: "500", ...extra });
    await until(`worker ${name}\n${program.output}`, () => alive(program) && program.events("started").length > 0);
    return program;
  }

  const job = async (runId: string) => (await backend.queue.latest([runId])).get(runId);
  const status = async (runId: string) => (await backend.store.getLatestCheckpoint(runId))?.executionSnapshot.run.status;
  return {
    espo: espo.state, github, hook: hook.state, model: model.state, ids, backend, startStudio, startWorker, job, status,
    settled: (runId: string, state: "done" | "parked") => until(`job of ${runId} to be ${state}`, async () => { const latest = await job(runId); return latest?.state === state && latest; }),
    reaches: (runId: string, wanted: string) => until(`${runId} to reach ${wanted}`, async () => (await status(runId)) === wanted),
    /** The request that a reviewer received for this Run. */
    request: (runId: string) => until(`remote request for ${runId}`, () => hook.state.received.map((item) => JSON.parse(item.body) as RemoteRequest).reverse().find((item) => item.runId === runId)),
    audit: async (runId: string): Promise<AuditEvent[]> => { const { events, valid } = await backend.readAudit([runId]); if (!valid) throw new Error("The Audit chain is broken."); return events; },
    trace: (runId: string): Promise<TraceEvent[]> => backend.readTrace(runId),
    async stop() {
      for (const program of running) if (program.child.exitCode === null && program.child.signalCode === null) await program.kill();
      await Promise.all([backend.close(), espo.close(), github.stop(), model.close(), hook.close()]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export type Stack = Awaited<ReturnType<typeof startStack>>;
