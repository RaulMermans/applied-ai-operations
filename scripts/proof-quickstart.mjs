import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { isolatedEnv } from "./child-env.mjs";
import { ROOT } from "./sdk-package.mjs";

/**
 * Runs the "Five minutes" section of docs/framework/quickstart.md as it stands,
 * in an empty home directory, with the packed archives. The browser steps go
 * through the HTTP API that Studio uses. The times are machine times. They say
 * nothing about how long a person needs.
 */
const archives = join(ROOT, "docs/release/out");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
const dirty = execFileSync("git", ["status", "--porcelain=v1"], { cwd: ROOT, encoding: "utf8" }).trim() !== "";
const allowDirty = process.argv.includes("--allow-dirty");
if (dirty && !allowDirty) throw new Error("The quickstart proof needs a clean committed worktree");
for (const kind of ["sdk", "studio"]) {
  const manifest = join(archives, kind, "manifest.json");
  if (!existsSync(manifest)) throw new Error(`Missing ${kind} archives. Run pnpm ${kind}:pack first`);
  if (JSON.parse(readFileSync(manifest, "utf8")).sourceCommit !== commit) throw new Error(`The ${kind} archives belong to another commit. Pack them again`);
}

const document = readFileSync(join(ROOT, "docs/framework/quickstart.md"), "utf8");
const section = /^## Five minutes\n([\s\S]*?)(?=^## )/m.exec(document)?.[1] ?? "";
const blocks = [...section.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map((match) => match[1].trim());
const studioAt = blocks.findIndex((block) => block.startsWith("npx aao studio"));
if (blocks.length !== 3 || studioAt !== 1) throw new Error("The quickstart no longer has the three command blocks this proof knows");

const home = mkdtempSync(join(tmpdir(), "aao-quickstart-"));
const env = isolatedEnv({ HOME: home, AAO_ARCHIVES: archives, npm_config_fund: "false", npm_config_audit: "false", npm_config_update_notifier: "false" });
let cwd = home;
const steps = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };

async function step(id, work) {
  const started = Date.now();
  const evidence = await work();
  steps.push({ id, elapsedMs: Date.now() - started, ...evidence });
}

/** One block in one shell. The next block starts where this one ended, as in a terminal. */
function shell(block) {
  const child = spawn("bash", ["-e", "-o", "pipefail", "-c", `${block}\npwd >&3`], { cwd, env, stdio: ["ignore", "pipe", "pipe", "pipe"] });
  const output = ["", "", "", ""];
  for (const fd of [1, 2, 3]) child.stdio[fd].on("data", (chunk) => { output[fd] += chunk; });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) { reject(new Error(`Quickstart block exited ${code}:\n${block}\n${(output[1] + output[2]).slice(-4000)}`)); return; }
      cwd = output[3].trim();
      resolve(output[1]);
    });
  });
}

const ADDRESS = "http://127.0.0.1:4000";
async function request(path, { session, body } = {}) {
  const response = await globalThis.fetch(`${ADDRESS}/api/v1/studio${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { origin: ADDRESS, ...(body === undefined ? {} : { "content-type": "application/json" }), ...(session ? { cookie: session.cookie, "x-aao-studio-csrf": session.csrf } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, headers: response.headers, json: await response.json().catch(() => ({})) };
}
async function signIn(token) {
  const response = await request("/session", { body: { token } });
  expect(response.status === 200, `Sign-in failed (${response.status})`);
  return { cookie: (response.headers.get("set-cookie") ?? "").split(";")[0], csrf: response.json.csrfToken };
}

let studio;
async function startStudio() {
  studio = spawn("bash", ["-c", `exec ${blocks[studioAt]}`], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let output = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Studio did not start\n${output}`)), 30_000);
    const read = (chunk) => { output += chunk; if (output.includes("AAO_STUDIO_REVIEWER_ID=")) { clearTimeout(timer); resolve(); } };
    studio.stdout.on("data", read);
    studio.stderr.on("data", read);
    studio.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Studio exited ${code}\n${output}`)); });
  });
  const address = `Open ${ADDRESS}/studio`;
  expect(output.includes(address) && section.includes(`<${ADDRESS}/studio>`), "The documented Studio address is wrong");
  const token = (name) => new RegExp(`^${name}=(\\S+)$`, "m").exec(output)?.[1];
  for (const name of ["AAO_STUDIO_REQUESTER_TOKEN", "AAO_STUDIO_REVIEWER_TOKEN"]) expect(section.includes(name) && token(name), `Studio did not print ${name}`);
  return { requester: token("AAO_STUDIO_REQUESTER_TOKEN"), reviewer: token("AAO_STUDIO_REVIEWER_TOKEN") };
}
async function stopStudio() {
  if (!studio || studio.exitCode !== null || studio.signalCode !== null) return;
  const closed = new Promise((resolve) => studio.once("exit", resolve));
  process.kill(-studio.pid, "SIGINT");
  const timer = setTimeout(() => process.kill(-studio.pid, "SIGKILL"), 5_000);
  await closed;
  clearTimeout(timer);
}

const approved = { priority: "urgent", labels: ["bug"], reply: "Payments fail for everyone. We are fixing it now." };
const runId = "run.quickstart";
try {
  await step("create-and-build", async () => { await shell(blocks[0]); return { directory: cwd.slice(home.length + 1) }; });
  let approval;
  await step("start-a-run", async () => {
    const session = await signIn((await startStudio()).requester);
    const { json: { workflow } } = await request("/workflows/ticket-triage", { session });
    const started = await request("/workflows/ticket-triage/runs", { session, body: { runId, input: workflow.exampleInput } });
    expect(started.json.status === "WAITING_FOR_APPROVAL", `The run did not wait: ${JSON.stringify(started.json).slice(0, 500)}`);
    expect(!existsSync(join(cwd, ".aao/desk.json")), "Something was written before the approval");
    const run = (await request(`/runs/${runId}`, { session })).json;
    expect(run.workspace.artifacts.map((item) => item.name).join() === "brief.md,findings.json", "The case files are missing");
    expect(run.outbox[0].fields.map((field) => field.path).join() === "arguments.priority,arguments.labels,arguments.reply", "The Outbox fields are wrong");
    approval = run.durable.wait;
    const own = await request(`/approvals/${approval.approvalId}/resolve`, { session, body: { decision: "approved", expectedFingerprint: approval.requestFingerprint } });
    expect(own.status === 403, `The requester was not refused (${own.status})`);
    await stopStudio();
    return { status: started.json.status, requesterApproval: own.status };
  });
  await step("correct-and-approve-after-a-restart", async () => {
    const session = await signIn((await startStudio()).reviewer);
    const edited = await request(`/approvals/${approval.approvalId}/edit-and-approve`, { session, body: {
      expectedFingerprint: approval.requestFingerprint, reason: "The ticket reports an outage.",
      changes: Object.entries(approved).map(([field, value]) => ({ path: `arguments.${field}`, value })),
    } });
    expect(edited.status === 200, `The edit was refused (${edited.status}): ${JSON.stringify(edited.json).slice(0, 500)}`);
    await stopStudio();
    return { status: edited.json.status };
  });
  await step("see-what-was-written", async () => {
    const output = await shell(blocks[2]);
    const ticket = JSON.parse(output.slice(output.indexOf("{")))["T-100"];
    expect(output.startsWith(`${runId} COMPLETED `), `The run is not completed: ${output.slice(0, 200)}`);
    expect(JSON.stringify([ticket.priority, ticket.labels, ticket.replies]) === JSON.stringify([approved.priority, approved.labels, [approved.reply]]), "The ticket does not hold the approved values");
    return { version: ticket.version };
  });
} finally {
  await stopStudio();
  rmSync(home, { recursive: true, force: true });
}
const report = { schemaVersion: 1, suite: "aao.quickstart", sourceCommit: commit, worktreeClean: !dirty, passed: true, commands: blocks, machineMs: steps.reduce((sum, item) => sum + item.elapsedMs, 0), steps, limitations: ["Machine time, not human time.", "The browser steps were made through the HTTP API of Studio."] };
writeFileSync(join(archives, "quickstart.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`QUICKSTART_OK ${report.machineMs}ms\n${steps.map((item) => JSON.stringify(item)).join("\n")}\n`);
