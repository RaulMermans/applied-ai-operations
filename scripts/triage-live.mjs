/**
 * Issue triage against a real GitHub repository and a real model, in Studio.
 * See examples/issue-triage/README.md. CI never runs this.
 *
 *   pnpm triage:live            checks the setup, then starts Studio
 *   pnpm triage:live --check    checks the setup only
 *
 * The checks only read. AAO writes to GitHub after a person approves, never before.
 */
/* global console, fetch, AbortSignal */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE = join(ROOT, "examples/issue-triage");
const LABELS_NEEDED = ["priority:p0", "priority:p1", "priority:p2", "priority:p3"];
const checkOnly = process.argv.slice(2).includes("--check");
const env = { ...process.env, AAO_EXECUTION_MODE: "live" };
let failed = false;
const report = (ok, text, help) => { failed ||= !ok; console.log(`${ok ? "OK  " : "FIX "} ${text}${ok || !help ? "" : `\n     ${help}`}`); };

const built = [join(EXAMPLE, "dist/execution-mode.js"), join(ROOT, "packages/integration-github-issues/dist/index.js"), join(ROOT, "apps/control-plane/dist/server.js"), join(ROOT, "apps/studio/dist/index.html")];
if (built.some((file) => !existsSync(file))) { console.error("The build is missing. Run `pnpm triage:live`, which builds first."); process.exit(1); }
const load = (file) => import(pathToFileURL(file).href);
const { resolveLiveProviders } = await load(built[0]);
const { createGitHubIssuesHttpProvider } = await load(built[1]);

let live;
try { live = resolveLiveProviders(env); } catch (error) { console.error(`FIX  ${error.message}`); process.exit(1); }
const { github, model } = live.identity;
const provider = createGitHubIssuesHttpProvider({ token: live.token, allowedRepositories: github.allowedRepositories, baseUrl: github.apiUrl });
for (const name of github.allowedRepositories) {
  const [owner, repo] = name.split("/");
  const labels = await provider.listLabels({ owner, repo, issueNumber: 1 }, {});
  report(labels.status === "succeeded", `GitHub answers for ${name}`, `${labels.reason}. Check the repository name, and that the token has "Issues: read and write" on it.`);
  if (labels.status !== "succeeded") continue;
  const missing = LABELS_NEEDED.filter((label) => !labels.value.includes(label));
  report(missing.length === 0, `${name} has the priority labels`, `AAO creates no labels. Create them once:\n${missing.map((label) => `     gh label create ${label} --repo ${name}`).join("\n")}`);
}
const headers = live.modelApiKey ? { authorization: `Bearer ${live.modelApiKey}` } : {};
const answer = await fetch(`${model.baseUrl}${model.kind === "ollama" ? "/api/tags" : "/models"}`, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) }).then((response) => (response.ok ? response.json() : undefined)).catch(() => undefined);
const names = (model.kind === "ollama" ? answer?.models : answer?.data)?.map((item) => item.name ?? item.id) ?? [];
report(answer !== undefined, `The model server answers at ${model.baseUrl}`, "Start it, and check the address and the key.");
if (answer !== undefined) report(names.some((name) => name === model.model || name === `${model.model}:latest`), `It has ${model.model}`, `It offers: ${names.slice(0, 10).join(", ") || "nothing"}`);

if (failed) { console.error("\nNothing was started, and nothing was written."); process.exit(1); }
if (!checkOnly) {
  console.log("\nStarting Studio. Sign in with the requester token to start a Run, and with the reviewer token to decide. Ctrl+C stops it.\n");
  const studio = spawn(process.execPath, [built[2], "--project", EXAMPLE], { cwd: ROOT, env, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => studio.kill(signal));
  studio.once("exit", (code) => { process.exitCode = code ?? 0; });
}
