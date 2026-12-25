/* global console */
/**
 * One command for the whole local tier (ADR-051): Postgres, the control plane
 * with Studio, and two workers, for one example project.
 *
 *   pnpm stack:local                  account-qualification
 *   pnpm stack:local issue-triage
 *
 * It uses `AAO_DATABASE_URL` if that is set, and starts Postgres from
 * `compose.yaml` otherwise. The target system and the model are fixtures unless the
 * environment selects live providers. Ctrl+C stops every process. The
 * database keeps its data.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_STATE = { "account-qualification": "AAO_FIXTURE_CRM_STATE", "issue-triage": "AAO_FIXTURE_GITHUB_STATE" };
const name = process.argv[2] ?? "account-qualification";
if (!Object.hasOwn(FIXTURE_STATE, name)) { console.error(`Unknown example ${name}. Use one of: ${Object.keys(FIXTURE_STATE).join(", ")}.`); process.exit(2); }
const project = join(ROOT, "examples", name);
const programs = {
  migrate: join(ROOT, "packages/durability-postgres/dist/cli.js"),
  studio: join(ROOT, "apps/control-plane/dist/server.js"),
  worker: join(ROOT, "apps/worker/dist/main.js"),
};
for (const file of [...Object.values(programs), join(project, "dist/requester-host.js"), join(ROOT, "apps/studio/dist/index.html")]) {
  if (!existsSync(file)) { console.error(`Run \`pnpm build\` first. Missing: ${file}`); process.exit(1); }
}

let databaseUrl = process.env.AAO_DATABASE_URL;
if (!databaseUrl) {
  const port = process.env.AAO_LOCAL_POSTGRES_PORT ?? "54320";
  const up = spawnSync("docker", ["compose", "up", "--detach", "--wait", "postgres"], { cwd: ROOT, stdio: "inherit" });
  if (up.status !== 0) { console.error("Docker Compose could not start Postgres. Start Docker, or set AAO_DATABASE_URL to a database that you run."); process.exit(1); }
  databaseUrl = `postgres://aao:local-development-only@127.0.0.1:${port}/aao`;
}
// The workers must see one target system, so the fixture keeps its state in a file.
const env = { AAO_EXECUTION_MODE: "fixture", [FIXTURE_STATE[name]]: join(project, ".aao/fixture-state.json"), ...process.env, AAO_DATABASE_URL: databaseUrl, AAO_PROJECT_ROOT: project };
if (spawnSync(process.execPath, [programs.migrate, "migrate"], { env, stdio: "inherit" }).status !== 0) process.exit(1);

const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
function start(name, file, args, extra = {}) {
  const child = spawn(process.execPath, [file, ...args], { cwd: ROOT, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on("line", (line) => console.log(`[${name}] ${line}`));
  child.once("exit", (code) => {
    children.delete(child);
    if (!stopping) { console.error(`[${name}] stopped with code ${code}. Stopping the rest.`); stop(1); }
  });
}
process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));
start("studio", programs.studio, ["--project", project]);
start("worker-1", programs.worker, [], { AAO_WORKER_ID: "local-worker-1", AAO_WORKER_HEALTH_PORT: process.env.AAO_WORKER_1_HEALTH_PORT ?? "4201" });
start("worker-2", programs.worker, [], { AAO_WORKER_ID: "local-worker-2", AAO_WORKER_HEALTH_PORT: process.env.AAO_WORKER_2_HEALTH_PORT ?? "4202" });
