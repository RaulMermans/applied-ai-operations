/**
 * Live pilot: a real EspoCRM in Docker, a real local model through Ollama, the
 * real Studio process, and a remote approval that resumes the Run by itself.
 * See docs/guides/live-pilot-account-qualification.md. CI never runs this.
 */
/* global Buffer, console, fetch, setTimeout */
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE = join(ROOT, "examples/account-qualification");
const COMPOSE = ["compose", "-p", "aao-live-pilot", "-f", join(EXAMPLE, "deploy/espocrm.compose.yaml")];
const WORKFLOW = "account-qualification-auto-resume";
const MAX_MODEL_TRIES = 3;
const args = new Set(process.argv.slice(2));
const unknownArgument = [...args].find((item) => !["--human", "--keep"].includes(item));
if (unknownArgument) { console.error(`Unknown option ${unknownArgument}. Use --human or --keep.`); process.exit(2); }
const human = args.has("--human");
const ownRemote = Boolean(process.env.AAO_REMOTE_APPROVAL_PUBLIC_URL);
if (ownRemote && !human) { console.error("Your own remote address is set, so a person must decide. Add --human."); process.exit(2); }

const results = [];
const check = (name, passed, detail = "") => {
  results.push({ name, passed: Boolean(passed), detail });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!passed) throw new Error(`Check failed: ${name}`);
};
const step = (text) => console.log(`\n${text}`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const listen = (server) => new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => done(server.address().port)); });
const freePort = async () => { const server = createServer(); const port = await listen(server); await new Promise((done) => server.close(done)); return port; };
const call = async (url, { method = "GET", headers = {}, body } = {}) => {
  const response = await fetch(url, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, headers: response.headers, text, json };
};

const crmPort = process.env.AAO_ESPOCRM_PORT ?? "8080";
const crm = `http://127.0.0.1:${crmPort}/api/v1`;
// The disposable instance's fixed test login, from the Compose file.
const admin = { authorization: `Basic ${Buffer.from("admin:aao-test-admin").toString("base64")}` };
const crmAdmin = async (method, path, body) => {
  const response = await call(`${crm}/${path}`, { method, headers: admin, ...(body ? { body } : {}) });
  if (response.status >= 300) throw new Error(`EspoCRM ${method} ${path} answered ${response.status}`);
  return response.json;
};

const ollama = (process.env.AAO_OLLAMA_BASE_URL ?? "http://127.0.0.1:11434").replace(/\/$/, "");
const model = process.env.AAO_OLLAMA_MODEL;
let startedCompose = false;
let studio;
let studioLog = "";
let hook;
let project;
const evidence = { schemaVersion: 1, suite: "aao.live-pilot.account-qualification", startedAt: new Date().toISOString(), reviewer: human ? "person" : "script", runs: [] };

function preflight() {
  if (!existsSync(join(EXAMPLE, "dist/requester-host.js")) || !existsSync(join(ROOT, "apps/studio/dist/index.html"))) throw new Error("The build is missing. Run `pnpm pilot:live`, which builds first.");
  if (!model) throw new Error("Set AAO_OLLAMA_MODEL to a model that Ollama already has, for example AAO_OLLAMA_MODEL=qwen2.5:3b.");
  try { execFileSync("docker", ["info"], { stdio: "ignore" }); } catch { throw new Error("Docker is not running."); }
  if (execFileSync("docker", [...COMPOSE, "ps", "-aq"], { encoding: "utf8" }).trim()) {
    throw new Error("An earlier pilot is still there. Remove it with `docker compose -p aao-live-pilot down -v`, then run again.");
  }
}

async function startCrm() {
  startedCompose = true;
  execFileSync("docker", [...COMPOSE, "up", "-d"], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, AAO_ESPOCRM_PORT: crmPort } });
  for (let waited = 0; ; waited += 2) {
    const ready = await call(`${crm}/App/user`, { headers: admin }).catch(() => undefined);
    if (ready?.status === 200) { evidence.espocrm = { version: ready.json?.settings?.version ?? "unknown" }; return; }
    if (waited > 240) throw new Error("EspoCRM did not become ready in four minutes.");
    await sleep(2_000);
  }
}

/** The API user can read and edit Accounts, and nothing else. */
async function provisionCrm() {
  const role = await crmAdmin("POST", "Role", { name: "AAO pilot", data: { Account: { create: "no", read: "all", edit: "all", delete: "no", stream: "no" } } });
  const user = await crmAdmin("POST", "User", { userName: "aao-pilot", lastName: "AAO pilot", type: "api", authMethod: "ApiKey", isActive: true, rolesIds: [role.id] });
  const account = (name) => crmAdmin("POST", "Account", { name, type: "Customer", industry: "Software", website: "https://northwind.example.test", description: "Signed a partner agreement in March. Listed as an official partner and co-sells with our team every quarter. Should be recorded as Partner." });
  return { apiKey: user.apiKey, accounts: [await account("Northwind Labs"), await account("Contoso Partners")] };
}

async function startHook(secret) {
  const received = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const [, timestamp, signature] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(request.headers["x-aao-signature"] ?? "") ?? [];
      const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest();
      const valid = signature !== undefined && timingSafeEqual(Buffer.from(signature, "hex"), expected);
      received.push({ valid, request: JSON.parse(body) });
      response.writeHead(valid ? 204 : 401).end();
    });
  });
  const port = await listen(server);
  return { received, url: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

async function startStudio(env, port) {
  studio = spawn(process.execPath, [join(ROOT, "packages/framework/dist/cli/main.js"), "studio", "--project", project, "--port", String(port)], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [studio.stdout, studio.stderr]) stream.on("data", (chunk) => { studioLog += chunk; });
  for (let waited = 0; !studioLog.includes("AAO_STUDIO_REVIEWER_ID="); waited += 200) {
    if (studio.exitCode !== null || waited > 30_000) throw new Error(`Studio did not start:\n${studioLog.replace(/(TOKEN=)\S+/g, "$1[hidden]")}`);
    await sleep(200);
  }
  const base = `http://127.0.0.1:${port}`;
  const login = await call(`${base}/api/v1/studio/session`, { method: "POST", body: { token: /AAO_STUDIO_REQUESTER_TOKEN=(\S+)/.exec(studioLog)[1] } });
  const headers = { cookie: login.headers.get("set-cookie").split(";")[0], "x-aao-studio-csrf": login.json.csrfToken };
  return {
    base,
    get: async (path) => (await call(`${base}/api/v1/studio${path}`, { headers })).json,
    post: (path, body = {}) => call(`${base}/api/v1/studio${path}`, { method: "POST", headers, body }),
  };
}

async function main() {
  step("1. Preflight");
  preflight();
  const tags = await call(`${ollama}/api/tags`).catch(() => undefined);
  const found = tags?.json?.models?.find((item) => item.name === model || item.name === `${model}:latest`);
  check("Ollama is reachable and has the model", found, model);
  evidence.model = { provider: "ollama", name: found.name, digest: found.digest };

  step("2. EspoCRM (disposable, loopback only)");
  await startCrm();
  const { apiKey, accounts } = await provisionCrm();
  check("EspoCRM is ready with a limited API user and two synthetic Accounts", apiKey && accounts.length === 2, `EspoCRM ${evidence.espocrm.version}`);

  step("3. Studio with remote approvals");
  project = mkdtempSync(join(tmpdir(), "aao-live-pilot-"));
  for (const item of ["aao.project.json", "workflows", "dist", "package.json"]) cpSync(join(EXAMPLE, item), join(project, item), { recursive: true });
  symlinkSync(join(EXAMPLE, "node_modules"), join(project, "node_modules"), "dir");
  const webhookSecret = randomBytes(32).toString("hex");
  hook = await startHook(webhookSecret);
  const [studioPort, remotePort] = [await freePort(), await freePort()];
  const env = {
    ...process.env,
    AAO_EXECUTION_MODE: "live", AAO_ESPOCRM_BASE_URL: `http://127.0.0.1:${crmPort}`, AAO_ESPOCRM_API_KEY: apiKey, AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: accounts.map((item) => item.id).join(","),
    AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: ollama, AAO_OLLAMA_MODEL: model,
    ...(ownRemote ? {} : { AAO_REMOTE_APPROVAL_PUBLIC_URL: `http://127.0.0.1:${remotePort}`, AAO_REMOTE_APPROVAL_PORT: String(remotePort), AAO_REMOTE_APPROVAL_SECRET: randomBytes(32).toString("hex"), AAO_REMOTE_APPROVAL_FORMAT: "webhook", AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: webhookSecret, AAO_REMOTE_APPROVAL_WEBHOOK_URL: hook.url }),
  };
  const api = await startStudio(env, studioPort);
  const remote = env.AAO_REMOTE_APPROVAL_PUBLIC_URL;
  const decide = (token, reason) => call(`${remote}/api/v1/remote/decision`, { method: "POST", body: { token, ...(reason ? { reason } : {}) } });
  check("Studio runs on loopback and the remote page is a separate address", (await call(`${api.base}/studio`)).status === 200 && (ownRemote || (await call(`${remote}/approve`)).status === 200 && (await call(`${remote}/studio`)).status === 404));

  /** Runs the Workflow until the model proposes a change. An abstention is a valid answer, so it is rejected and tried again. */
  const propose = async (label, account) => {
    for (let attempt = 1; attempt <= MAX_MODEL_TRIES; attempt += 1) {
      const runId = `${label}-${attempt}`;
      const seconds = Date.now();
      const { json } = await api.post(`/workflows/${WORKFLOW}/runs`, { runId, input: { accountId: account.id } });
      const detail = await api.get(`/runs/${runId}`);
      const outbox = detail?.outbox?.[0];
      evidence.runs.push({ runId, status: json?.status, failureCode: json?.failureCode ?? null, mode: outbox?.proposed?.arguments?.mode ?? null, seconds: Math.round((Date.now() - seconds) / 1000) });
      if (json?.status !== "WAITING_FOR_APPROVAL") { console.log(`      Model try ${attempt}: no valid proposal (${json?.failureCode ?? json?.error?.code ?? "unknown"}). AAO failed closed.`); continue; }
      if (outbox.proposed.arguments.mode === "update") return { runId, detail, outbox };
      console.log(`      Model try ${attempt}: it abstained.`);
      if (!ownRemote) await decide(hook.received.at(-1).request.callback.rejectToken, "Pilot needs a proposed change.");
    }
    throw new Error(`The model proposed no change in ${MAX_MODEL_TRIES} tries. Use a larger model.`);
  };
  const crmAccount = (account) => crmAdmin("GET", `Account/${account.id}`);

  step("4. Case, proposal, and remote approval");
  const [first, second] = accounts;
  const before = await crmAccount(first);
  const { runId, detail, outbox } = await propose("pilot-approve", first);
  check("The live model produced a valid proposal", outbox.status === "pending", `${before.type} to ${outbox.proposed.arguments.newType}`);
  check("The case workspace holds the brief, findings, and proposal", detail.workspace.artifacts.length === 3 && detail.workspace.withheld.length === 0);
  let token;
  if (!ownRemote) {
    const delivery = hook.received.at(-1);
    check("The reviewer webhook got one correctly signed request", delivery.valid && delivery.request.runId === runId);
    token = delivery.request.links.approve.split("#")[1];
    const forged = `${token.slice(0, -4)}${token.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    check("A forged link is refused", (await decide(forged)).status === 401);
    if (human) console.log(`\n      Open this link in a browser and approve:\n      ${delivery.request.links.approve}\n`);
  } else {
    check("The request reached your webhook", outbox.remote?.status === "sent");
    console.log("\n      Open the link in your message and approve.\n");
  }
  check("Nothing was written before the approval", (await crmAccount(first)).versionNumber === before.versionNumber);
  if (human) {
    const token = (name) => new RegExp(`AAO_STUDIO_${name}_TOKEN=(\\S+)`).exec(studioLog)[1];
    console.log(`      Studio, if you want to look: ${api.base}/studio#/runs/${runId}`);
    console.log(`      Local sign-in tokens, valid until this pilot ends: requester ${token("REQUESTER")}  reviewer ${token("REVIEWER")}`);
    for (let waited = 0; (await api.get(`/runs/${runId}`)).outbox[0].status === "pending"; waited += 2) {
      if (waited > 3_600) throw new Error("Nobody decided within an hour.");
      await sleep(2_000);
    }
    for (let waited = 0; (await api.get(`/runs/${runId}`)).durable.status !== "COMPLETED" && waited < 60; waited += 1) await sleep(1_000);
  } else {
    const decided = await decide(token);
    check("The signed link approves the change", decided.status === 200 && decided.json.status === "approved", decided.json?.message);
  }

  step("5. Automatic resume and the live CRM");
  const after = await crmAccount(first);
  const done = await api.get(`/runs/${runId}`);
  const record = done.outbox[0];
  check("The Run completed without a manual resume", done.durable.status === "COMPLETED" && record.resumed?.trigger === "approval");
  check("EspoCRM holds exactly the approved value, written once", after.type === record.approved.arguments.newType && after.versionNumber === before.versionNumber + 1, `${before.type} to ${after.type}, version ${before.versionNumber} to ${after.versionNumber}`);
  check("Approver, channel, and resumer are recorded separately", record.evidence === "verified" && record.decidedBy === "demo.manager" && record.channel.startsWith("remote-") && record.resumed.by === "aao.auto-resume", `${record.decidedBy}, ${record.channel}, ${record.resumed.by}`);
  if (token) {
    check("The used link is refused", (await decide(token)).status === 409);
    check("A repeated resume writes nothing", (await api.post(`/runs/${runId}/resume`)).json.status === "COMPLETED" && (await crmAccount(first)).versionNumber === after.versionNumber);
  }

  if (!human) {
    step("6. Someone else edits the record while the approval is open");
    const conflict = await propose("pilot-conflict", second);
    await crmAdmin("PUT", `Account/${second.id}`, { description: "Changed by a colleague." });
    const edited = await crmAccount(second);
    const decided = await decide(hook.received.at(-1).request.links.approve.split("#")[1]);
    const kept = await crmAccount(second);
    const failed = await api.get(`/runs/${conflict.runId}`);
    check("AAO does not overwrite the colleague's change", decided.status === 200 && kept.versionNumber === edited.versionNumber && kept.type === edited.type);
    check("The approval is kept and the reason is shown", failed.durable.status === "FAILED" && failed.outbox[0].status === "approved" && failed.durable.externalActions[0].outcome.reasonCode === "PRECONDITION_FAILED");
    check("A blind retry is refused", (await api.post(`/runs/${conflict.runId}/retry-external`)).status === 409);
  }
  check("No secret or link reached the Studio log", ![apiKey, env.AAO_REMOTE_APPROVAL_SECRET, webhookSecret, "aao1."].some((value) => value && studioLog.includes(value)));
}

let failure;
try {
  await main();
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
  console.error(`\n${failure}`);
} finally {
  evidence.passed = failure === undefined;
  evidence.finishedAt = new Date().toISOString();
  evidence.checks = results;
  if (failure) evidence.failure = failure;
  evidence.sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  evidence.cleanTree = execFileSync("git", ["status", "--porcelain=v1"], { cwd: ROOT, encoding: "utf8" }).trim() === "";
  const output = join(ROOT, "docs/release/out/live-pilot");
  mkdirSync(output, { recursive: true });
  const file = join(output, `${evidence.startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`);
  if (args.has("--keep") && startedCompose) {
    console.log(`\nKept: EspoCRM on http://127.0.0.1:${crmPort} and the project in ${project}. Remove EspoCRM with: docker compose -p aao-live-pilot down -v`);
  } else {
    if (startedCompose) execFileSync("docker", [...COMPOSE, "down", "-v"], { stdio: "ignore" });
    if (project) rmSync(project, { recursive: true, force: true });
  }
  studio?.kill("SIGTERM");
  hook?.close();
  console.log(`\n${failure ? "AAO_LIVE_PILOT_FAILED" : "AAO_LIVE_PILOT_PASSED"}  ${results.filter((item) => item.passed).length}/${results.length} checks. Evidence: ${file}`);
  process.exitCode = failure ? 1 : 0;
}
