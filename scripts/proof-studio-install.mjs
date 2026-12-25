import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { ROOT, SDK_VERSION } from "./sdk-package.mjs";
import { isolatedEnv } from "./child-env.mjs";

function run(command, args, cwd, env, expected = 0) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === expected ? resolveRun({ stdout, stderr, code }) :
      reject(new Error(`${command} ${args.join(" ")} exited ${code}\n${(stdout + stderr).slice(-4000)}`)));
  });
}

function jsonRequest(port, { method, path, cookie, csrf, body }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      host: `127.0.0.1:${port}`,
      origin: `http://127.0.0.1:${port}`,
      accept: "application/json",
    };
    if (payload) headers["content-type"] = "application/json";
    if (cookie) headers.cookie = cookie;
    if (csrf) headers["x-aao-studio-csrf"] = csrf;
    const req = httpRequest({ hostname: "127.0.0.1", port, path, method, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => {
        let json = null;
        if (text) {
          try { json = JSON.parse(text); } catch { json = null; }
        }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function startStudio(args, cwd, env, port, readyMarker = null) {
  const child = spawn("npx", ["--no-install", "aao", "studio", ...args, "--port", String(port)], {
    cwd,
    env: { ...env, AAO_CONTROL_PLANE_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  let started = false;
  await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`Studio did not start\n${stdout}\n${stderr}`)), 25_000);
    const onData = (chunk, stream) => {
      if (stream === "out") stdout += chunk;
      else stderr += chunk;
      if (!started && stdout.includes(`Open http://127.0.0.1:${port}/studio`) &&
          (readyMarker === null || stdout.includes(readyMarker))) {
        started = true;
        clearTimeout(timer);
        resolveReady();
      }
    };
    child.stdout.on("data", (chunk) => onData(chunk, "out"));
    child.stderr.on("data", (chunk) => onData(chunk, "err"));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (started) return;
      clearTimeout(timer);
      reject(new Error(`Studio exited ${code}\n${stdout}\n${stderr}`));
    });
  });
  return { child, stdout, stderr };
}

async function stopStudio(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  await Promise.race([
    new Promise((resolveClose) => child.once("exit", resolveClose)),
    new Promise((resolveKill) => {
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        resolveKill();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolveKill();
      });
    }),
  ]);
}

function sessionFrom(response) {
  const cookie = String(response.headers["set-cookie"] ?? "").split(";")[0];
  if (response.status !== 200 || !cookie || typeof response.json?.csrfToken !== "string") {
    throw new Error(`Authentication failed (${response.status}): ${response.text.slice(0, 800)}`);
  }
  return { cookie, csrf: response.json.csrfToken, identity: response.json.identity };
}

function packIntegration(output, id, description) {
  const source = join(ROOT, `packages/${id}`);
  if (!existsSync(join(source, "dist/index.js"))) throw new Error(`Build @aao/${id} before packing`);
  const staging = mkdtempSync(join(tmpdir(), `aao-${id}-pack-`));
  cpSync(join(source, "dist"), join(staging, "dist"), { recursive: true });
  cpSync(join(source, "README.md"), join(staging, "README.md"));
  cpSync(join(ROOT, "LICENSE"), join(staging, "LICENSE"));
  const release = {
    name: `@aao/${id}`,
    version: SDK_VERSION,
    description,
    license: "MIT",
    type: "module",
    engines: { node: ">=22.23.4 <23.0.0" },
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    dependencies: { "@aao/framework": SDK_VERSION },
  };
  writeFileSync(join(staging, "package.json"), JSON.stringify(release, null, 2) + "\n");
  const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", output, "--silent"], { cwd: staging, encoding: "utf8" }).trim();
  rmSync(staging, { recursive: true, force: true });
  return join(output, basename(packed.split("\n").at(-1)));
}

function copyTrustedProject(target, name) {
  const source = join(ROOT, `examples/${name}`);
  if (!existsSync(join(source, "dist/requester-host.js"))) {
    throw new Error(`Build examples/${name} before the Studio consumer journey`);
  }
  mkdirSync(target, { recursive: true });
  for (const file of [
    "aao.project.json",
    `workflows/${name}.yaml`,
    `workflows/${name}-auto-resume.yaml`,
    "examples/input.json",
    "dist",
  ]) {
    cpSync(join(source, file), join(target, file), { recursive: true });
  }
}

const sdkDir = join(ROOT, "docs/release/out/sdk");
const studioDir = join(ROOT, "docs/release/out/studio");
if (!existsSync(join(sdkDir, "manifest.json"))) throw new Error("Run pnpm sdk:pack first");
if (!existsSync(join(studioDir, "manifest.json"))) throw new Error("Run pnpm studio:pack first");

const sdkManifest = JSON.parse(readFileSync(join(sdkDir, "manifest.json"), "utf8"));
const studioManifest = JSON.parse(readFileSync(join(studioDir, "manifest.json"), "utf8"));
const extraDir = mkdtempSync(join(tmpdir(), "aao-studio-extra-"));
const tarballs = [
  ...sdkManifest.artifacts.map((item) => join(sdkDir, item.file)),
  ...studioManifest.artifacts.map((item) => join(studioDir, item.file)),
  packIntegration(extraDir, "integration-espocrm", "Optional EspoCRM qualification Tools. Not part of the Framework closure."),
  packIntegration(extraDir, "integration-github-issues", "Optional GitHub issue triage Tools. Not part of the Framework closure."),
];

const sdkOnly = mkdtempSync(join(tmpdir(), "aao-studio-sdkonly-"));
const withStudio = mkdtempSync(join(tmpdir(), "aao-studio-consumer-"));
const env = isolatedEnv({
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
  AAO_EXECUTION_MODE: "fixture",
  AAO_MODEL_PROVIDER: "scripted",
});
let operationalChild = null;
let webhook = null;

try {
  writeFileSync(join(sdkOnly, "package.json"), JSON.stringify({ name: "sdk-only", private: true, type: "module" }, null, 2));
  const frameworkTar = tarballs.find((file) => file.includes("aao-framework-"));
  await run("npm", ["install", "--ignore-scripts", frameworkTar, ...sdkManifest.artifacts.filter((item) => item.name !== "@aao/framework").map((item) => join(sdkDir, item.file))], sdkOnly, env);
  const missing = await run("npx", ["--no-install", "aao", "studio", "--demo"], sdkOnly, env, 2);
  if (!missing.stderr.includes("AAO_STUDIO_UNAVAILABLE")) throw new Error(`SDK-only install did not fail closed:\n${missing.stderr}`);

  writeFileSync(join(withStudio, "package.json"), JSON.stringify({
    name: "studio-consumer",
    private: true,
    type: "module",
    dependencies: {
      "@aao/framework": SDK_VERSION,
      "@aao/control-plane": SDK_VERSION,
      "@aao/studio": SDK_VERSION,
      "@aao/integration-espocrm": SDK_VERSION,
      "@aao/integration-github-issues": SDK_VERSION,
    },
  }, null, 2));
  await run("npm", ["install", "--ignore-scripts", ...tarballs], withStudio, env);
  const resolved = execFileSync("node", ["-e", "const {createRequire}=require('node:module'); const r=createRequire(process.cwd()+'/package.json'); process.stdout.write(r.resolve('@aao/control-plane/studio')+'\\n'+r.resolve('@aao/studio/package.json'))"], { cwd: withStudio, encoding: "utf8", env });
  if (!resolved.includes("node_modules/@aao/control-plane") || !resolved.includes("node_modules/@aao/studio")) {
    throw new Error(`Independent resolution failed:\n${resolved}`);
  }
  if (resolved.includes(ROOT)) throw new Error(`Consumer resolved into the monorepo:\n${resolved}`);

  const demo = await startStudio(["--demo"], withStudio, env, 4011);
  const page = await jsonRequest(4011, { method: "GET", path: "/studio" });
  if (page.status !== 200 || !page.text.includes("root")) throw new Error(`Studio assets not served (${page.status})`);
  await stopStudio(demo.child);

  const projectRoot = join(withStudio, "account-qualification");
  copyTrustedProject(projectRoot, "account-qualification");
  const operational = await startStudio(["--project", "account-qualification"], withStudio, env, 4012,
    "AAO_STUDIO_REVIEWER_TOKEN=");
  operationalChild = operational.child;
  const token = (name) => {
    const match = operational.stdout.match(new RegExp(`AAO_STUDIO_${name}_TOKEN=([a-f0-9]+)`));
    if (!match) throw new Error(`Missing ${name} token\n${operational.stdout}`);
    return match[1];
  };
  const requesterToken = token("REQUESTER");
  const reviewerToken = token("REVIEWER");

  const requesterLogin = await jsonRequest(4012, { method: "POST", path: "/api/v1/studio/session", body: { token: requesterToken } });
  const requester = sessionFrom(requesterLogin);
  if (requester.identity.authority !== "execute") throw new Error("Requester session is not execute authority");
  const workflows = await jsonRequest(4012, { method: "GET", path: "/api/v1/studio/workflows", cookie: requester.cookie });
  if (!workflows.json?.workflows?.some((item) => item.workflowId === "account-qualification")) {
    throw new Error(`Trusted project did not expose the workflow:\n${workflows.text.slice(0, 800)}`);
  }
  const compiled = await jsonRequest(4012, { method: "GET", path: "/api/v1/studio/workflows/account-qualification", cookie: requester.cookie });
  if (!compiled.json?.workflow?.nodes?.some((node) => node.id === "approve")) {
    throw new Error("Compiled workflow inspection is missing the approval node");
  }
  const runId = `run.consumer.${Date.now()}`;
  const started = await jsonRequest(4012, {
    method: "POST",
    path: "/api/v1/studio/workflows/account-qualification/runs",
    cookie: requester.cookie,
    csrf: requester.csrf,
    body: { runId, input: { accountId: "acc001", scenario: "well_supported" } },
  });
  if (started.status !== 200 || started.json?.status !== "WAITING_FOR_APPROVAL") {
    throw new Error(`Start run failed (${started.status}): ${started.text.slice(0, 800)}`);
  }
  const waiting = await jsonRequest(4012, { method: "GET", path: `/api/v1/studio/runs/${runId}`, cookie: requester.cookie });
  const approvalId = waiting.json?.durable?.wait?.approvalId;
  const fingerprint = waiting.json?.durable?.wait?.requestFingerprint;
  if (waiting.json?.summary?.status !== "WAITING_FOR_APPROVAL" || typeof approvalId !== "string" || typeof fingerprint !== "string") {
    throw new Error(`Run did not wait for an exact Approval:\n${waiting.text.slice(0, 800)}`);
  }
  const approval = await jsonRequest(4012, { method: "GET", path: `/api/v1/studio/approvals/${approvalId}`, cookie: requester.cookie });
  if (approval.json?.approval?.subject?.operation !== "espocrm.account.apply_qualification") {
    throw new Error(`Approval subject was not the exact mutation:\n${approval.text.slice(0, 800)}`);
  }
  const reviewerLogin = await jsonRequest(4012, { method: "POST", path: "/api/v1/studio/session", body: { token: reviewerToken } });
  const reviewer = sessionFrom(reviewerLogin);
  if (reviewer.identity.authority !== "review") throw new Error("Reviewer session is not review authority");
  const approved = await jsonRequest(4012, {
    method: "POST",
    path: `/api/v1/studio/approvals/${approvalId}/resolve`,
    cookie: reviewer.cookie,
    csrf: reviewer.csrf,
    body: { decision: "approved", expectedFingerprint: fingerprint },
  });
  if (approved.status !== 200 || approved.json?.status !== "approved") {
    throw new Error(`Approval resolve failed (${approved.status}): ${approved.text.slice(0, 800)}`);
  }
  const resumed = await jsonRequest(4012, {
    method: "POST",
    path: `/api/v1/studio/runs/${runId}/resume`,
    cookie: requester.cookie,
    csrf: requester.csrf,
    body: {},
  });
  if (resumed.status !== 200 || resumed.json?.status !== "COMPLETED") {
    throw new Error(`Resume failed (${resumed.status}): ${resumed.text.slice(0, 800)}`);
  }
  const completed = await jsonRequest(4012, { method: "GET", path: `/api/v1/studio/runs/${runId}`, cookie: requester.cookie });
  if (completed.json?.durable?.externalActions?.[0]?.outcome?.status !== "confirmed") {
    throw new Error(`Final outcome was not a confirmed apply:\n${completed.text.slice(0, 800)}`);
  }
  await stopStudio(operational.child);
  operationalChild = null;

  // Remote approval and automatic resume, from the same installed packages.
  const webhookSecret = randomBytes(32).toString("hex");
  const deliveries = [];
  webhook = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const [, timestamp, signature] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(request.headers["x-aao-signature"])) ?? [];
      deliveries.push({ valid: createHmac("sha256", webhookSecret).update(`${timestamp}.${body}`).digest("hex") === signature, request: JSON.parse(body) });
      response.writeHead(204).end();
    });
  });
  await new Promise((resolveListen) => webhook.listen(4015, "127.0.0.1", resolveListen));
  const remote = await startStudio(["--project", "account-qualification"], withStudio, {
    ...env,
    AAO_REMOTE_APPROVAL_PUBLIC_URL: "http://127.0.0.1:4014",
    AAO_REMOTE_APPROVAL_PORT: "4014",
    AAO_REMOTE_APPROVAL_SECRET: randomBytes(32).toString("hex"),
    AAO_REMOTE_APPROVAL_WEBHOOK_URL: "http://127.0.0.1:4015/",
    AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: webhookSecret,
  }, 4013, "AAO_STUDIO_REVIEWER_TOKEN=");
  operationalChild = remote.child;
  const remoteLogin = sessionFrom(await jsonRequest(4013, { method: "POST", path: "/api/v1/studio/session", body: { token: /AAO_STUDIO_REQUESTER_TOKEN=([a-f0-9]+)/.exec(remote.stdout)[1] } }));
  const remoteRun = `run.consumer.remote.${Date.now()}`;
  const remoteStart = await jsonRequest(4013, {
    method: "POST", path: "/api/v1/studio/workflows/account-qualification-auto-resume/runs", cookie: remoteLogin.cookie, csrf: remoteLogin.csrf,
    body: { runId: remoteRun, input: { accountId: "acc001", scenario: "well_supported" } },
  });
  if (remoteStart.json?.status !== "WAITING_FOR_APPROVAL" || deliveries.length !== 1 || !deliveries[0].valid) {
    throw new Error(`Remote request was not delivered (${deliveries.length}): ${remoteStart.text.slice(0, 800)}`);
  }
  const linkToken = deliveries[0].request.callback.approveToken;
  const decide = (value) => jsonRequest(4014, { method: "POST", path: "/api/v1/remote/decision", body: { token: value } });
  const forged = await decide(`${linkToken.slice(0, -4)}${linkToken.endsWith("AAAA") ? "BBBB" : "AAAA"}`);
  const decided = await decide(linkToken);
  const replayed = await decide(linkToken);
  if (forged.status !== 401 || decided.status !== 200 || replayed.status !== 409) {
    throw new Error(`Remote decision answered ${forged.status}, ${decided.status}, ${replayed.status}: ${decided.text.slice(0, 800)}`);
  }
  const remoteDone = await jsonRequest(4013, { method: "GET", path: `/api/v1/studio/runs/${remoteRun}`, cookie: remoteLogin.cookie });
  const record = remoteDone.json?.outbox?.[0];
  if (remoteDone.json?.durable?.externalActions?.[0]?.outcome?.status !== "confirmed" || record?.channel !== "remote-webhook" || record?.resumed?.trigger !== "approval" || record?.evidence !== "verified") {
    throw new Error(`Remote approval did not resume the Run:\n${remoteDone.text.slice(0, 1200)}`);
  }
  if ((await jsonRequest(4014, { method: "GET", path: "/api/v1/studio/runs" })).status !== 404) throw new Error("The remote listener exposes Studio");
  await stopStudio(remote.child);
  operationalChild = null;

  // The second Workflow, with an edit of three fields, and its export as a regression case.
  copyTrustedProject(join(withStudio, "issue-triage"), "issue-triage");
  const triage = await startStudio(["--project", "issue-triage"], withStudio, { ...env, AAO_FIXTURE_GITHUB_STATE: join(withStudio, "issue-triage/.aao/fixture-state.json") }, 4016, "AAO_STUDIO_REVIEWER_TOKEN=");
  operationalChild = triage.child;
  const [triageRequester, triageReviewer] = await Promise.all(["REQUESTER", "REVIEWER"].map(async (name) => sessionFrom(await jsonRequest(4016, { method: "POST", path: "/api/v1/studio/session", body: { token: new RegExp(`AAO_STUDIO_${name}_TOKEN=([a-f0-9]+)`).exec(triage.stdout)[1] } }))));
  const as = (person, method, path, body) => jsonRequest(4016, { method, path: `/api/v1/studio${path}`, cookie: person.cookie, csrf: person.csrf, ...(body ? { body } : {}) });
  const triageRun = `run.consumer.triage.${Date.now()}`;
  const triageStart = await as(triageRequester, "POST", "/workflows/issue-triage-auto-resume/runs", { runId: triageRun, input: { owner: "acme", repo: "widgets", issueNumber: 7 } });
  if (triageStart.json?.status !== "WAITING_FOR_APPROVAL") throw new Error(`Triage did not wait: ${triageStart.text.slice(0, 800)}`);
  const triageWait = (await as(triageRequester, "GET", `/runs/${triageRun}`)).json.durable.wait;
  const edited = await as(triageReviewer, "POST", `/approvals/${triageWait.approvalId}/edit-and-approve`, {
    expectedFingerprint: triageWait.requestFingerprint, reason: "Nobody can pay.",
    changes: [{ path: "arguments.priority", value: "p0" }, { path: "arguments.labels", value: ["bug", "security"] }, { path: "arguments.commentBody", value: "Checkout has our highest priority." }],
  });
  const triageDone = await as(triageRequester, "GET", `/runs/${triageRun}`);
  if (triageDone.json?.summary?.status !== "COMPLETED" || triageDone.json?.outbox?.[0]?.changes?.length !== 3 || triageDone.json?.durable?.externalActions?.[0]?.outcome?.status !== "confirmed") {
    throw new Error(`The edited triage was not applied (${edited.status}): ${edited.text.slice(0, 400)}\n${triageDone.text.slice(0, 800)}`);
  }
  await stopStudio(triage.child);
  operationalChild = null;
  const exportedCases = JSON.parse((await run("npx", ["--no-install", "aao-corrections", "export", "--project", "issue-triage", "--workflow", "issue-triage-auto-resume"], withStudio, env)).stdout);
  if (exportedCases.exported.length !== 1 || exportedCases.refused.length !== 0) throw new Error(`The correction was not exported: ${JSON.stringify(exportedCases)}`);

  process.stdout.write("AAO_ISSUE_TRIAGE_CONSUMER_JOURNEY_VERIFIED\n");
  process.stdout.write("AAO_CORRECTIONS_EXPORT_CONSUMER_JOURNEY_VERIFIED\n");
  process.stdout.write("AAO_REMOTE_APPROVAL_CONSUMER_JOURNEY_VERIFIED\n");
  process.stdout.write("AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED\n");
  process.stdout.write("AAO_STUDIO_AUTOMATED_CONSUMER_JOURNEY_VERIFIED\n");
  process.stdout.write("AAO_INDEPENDENT_CONSUMER_JOURNEY_VERIFIED is not emitted; this is an automated fixture journey, not independent human adoption.\n");
  process.stdout.write(`consumer=${withStudio}\n`);
} finally {
  if (operationalChild) await stopStudio(operationalChild);
  webhook?.close();
  rmSync(sdkOnly, { recursive: true, force: true });
  rmSync(withStudio, { recursive: true, force: true });
  rmSync(extraDir, { recursive: true, force: true });
}
