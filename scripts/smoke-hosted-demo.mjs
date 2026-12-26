#!/usr/bin/env node
/**
 * Starts the public demo exactly as the container does: the command and the
 * environment come from the Dockerfile, and nothing else is set, so there is
 * no database, no identity provider, and no credential. Needs `pnpm build`.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

const runtime = readFileSync("Dockerfile", "utf8").split(/^FROM .* AS runtime$/m)[1];
assert.ok(runtime, "The Dockerfile has no runtime stage.");
const settings = Object.fromEntries([.../^ENV ((?:.*\\\n)*.*)$/m.exec(runtime)[1].matchAll(/(\w+)=(\S+)/g)].map((match) => [match[1], match[2]]));
const [command, ...args] = JSON.parse(/^CMD (\[.*\])$/m.exec(runtime)[1]);
assert.deepEqual(settings, { NODE_ENV: "production", AAO_HOSTED_DEMO: "1", PORT: "8080" });
assert.equal(command, "node");

const port = await new Promise((resolve, reject) => {
  const probe = createServer().once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
});
const child = spawn(process.execPath, args, { env: { ...settings, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
const ended = new Promise((resolve) => child.once("exit", resolve));
const origin = `http://127.0.0.1:${port}`;
const get = async (path) => {
  const response = await globalThis.fetch(origin + path);
  const text = await response.text();
  assert.equal(response.status, 200, `${path}: ${response.status} ${text}`);
  assert.equal(response.headers.get("set-cookie"), null);
  return text;
};
const json = async (path) => JSON.parse(await get(`/api/v1/studio${path}`));
try {
  for (let left = 100; ; left -= 1) {
    if ((await globalThis.fetch(`${origin}/health/ready`).catch(() => undefined))?.ok) break;
    if (left === 0 || child.exitCode !== null) throw new Error(`The demo did not start: ${output}`);
    await new Promise((done) => globalThis.setTimeout(done, 100));
  }
  // The built Studio, not a placeholder, and every file that its page loads.
  const page = await get("/studio");
  const files = [...page.matchAll(/(?:src|href)="(\/studio\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(files.some((file) => file.endsWith(".js")) && files.some((file) => file.endsWith(".css")), "The page does not load the built Studio.");
  for (const file of files) await get(file);

  const { runs } = await json("/runs");
  assert.ok(runs.some((run) => run.status === "WAITING_FOR_APPROVAL"), "No Run waits for approval.");
  assert.ok(!runs.some((run) => run.status === "WAITING"), "A Run has the old status.");
  const { workspace, outbox } = await json("/runs/run.northstar.cr.001/workspace");
  assert.deepEqual(workspace.artifacts.map((item) => item.name), ["brief.md", "findings.json", "proposed-crm-update.json"]);
  assert.match(workspace.artifacts[0].content, /Sample content/);
  assert.deepEqual(outbox[0].editable, []);
  const session = await json("/session");
  assert.deepEqual([session.boundHost, session.capabilities.execute, session.capabilities.resolveApprovals], ["hosted-demo", false, false]);

  for (const path of ["/api/v1/studio/session", "/api/v1/studio/workflows/x/runs", "/api/v1/studio/approvals/x/resolve", "/api/v1/remote/decision", "/api/v1/runs", "/auth/logout"]) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await globalThis.fetch(origin + path, { method })).status, 405, `${method} ${path}`);
  }
  for (const path of ["/auth/login", "/auth/callback", "/approve", "/api/v1/runs/x", "/api/v1/studio/admin/members"]) assert.equal((await globalThis.fetch(origin + path, { redirect: "manual" })).status, 404, path);
  child.kill("SIGTERM");
  assert.equal(await ended, 0, output);
} finally { child.kill("SIGKILL"); }
process.stdout.write("HOSTED_DEMO_SMOKE_OK\n");
