import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, SDK_VERSION, assertSdkManifest, verifyArtifactHashes } from "./sdk-package.mjs";

const sha1 = (bytes) => createHash("sha1").update(bytes).digest("hex");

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

async function startRegistry(manifest, directory) {
  const packages = new Map(manifest.artifacts.map((item) => {
    const bytes = readFileSync(join(directory, item.file));
    const packageJson = JSON.parse(execFileSync("tar", ["-xOf", join(directory, item.file), "package/package.json"], { encoding: "utf8" }));
    return [item.name, { item, bytes, packageJson }];
  }));
  const server = createServer((request, response) => {
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    const pathname = decodeURIComponent((request.url ?? "/").split("?")[0]).slice(1);
    if (pathname.startsWith("tarballs/")) {
      const file = pathname.slice("tarballs/".length);
      const record = [...packages.values()].find(({ item }) => item.file === file);
      if (!record) { response.writeHead(404).end(); return; }
      response.writeHead(200, { "content-type": "application/octet-stream", "content-length": record.bytes.length }).end(record.bytes);
      return;
    }
    const record = packages.get(pathname);
    if (!record) { response.writeHead(404).end(); return; }
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const metadata = {
      _id: pathname, name: pathname, "dist-tags": { latest: SDK_VERSION },
      versions: { [SDK_VERSION]: {
        ...record.packageJson,
        dist: { tarball: `http://127.0.0.1:${port}/tarballs/${record.item.file}`, shasum: sha1(record.bytes) },
      } },
    };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(metadata));
  });
  await new Promise((resolveServer, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolveServer()); });
  return server;
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const directory = join(ROOT, "docs/release/out/sdk");
if (!existsSync(join(directory, "manifest.json"))) throw new Error("Packed SDK artifacts are required; run pnpm sdk:pack on a clean worktree after build");
const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
assertSdkManifest(manifest, new Set(manifest.packageOrder));
verifyArtifactHashes(manifest, directory);

const consumer = mkdtempSync(join(tmpdir(), "aao-external-sdk-"));
const server = await startRegistry(manifest, directory);
const address = server.address();
const registry = `http://127.0.0.1:${address.port}/`;
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? "/tmp",
  NPM_CONFIG_USERCONFIG: join(consumer, ".npmrc"), NPM_CONFIG_CACHE: process.env.npm_config_cache ?? join(process.env.HOME, ".npm"),
  CI: "true", NODE_PATH: "",
};

let crm;
try {
  writeFileSync(join(consumer, ".npmrc"), `@aao:registry=${registry}\nregistry=https://registry.npmjs.org/\nengine-strict=true\nignore-scripts=true\nfund=false\naudit=false\n`);
  mkdirSync(join(consumer, "src"), { recursive: true });
  mkdirSync(join(consumer, "workflows"), { recursive: true });
  mkdirSync(join(consumer, "examples"), { recursive: true });
  const source = join(ROOT, "examples/governed-crm-update");
  for (const file of ["aao.project.json", "tsconfig.json", "workflows/crm-account-status.yaml", "examples/input.json", "src/shared.ts", "src/requester-host.ts", "src/reviewer-host.ts", "src/reference-crm.ts"]) {
    cpSync(join(source, file), join(consumer, file));
  }
  writeFileSync(join(consumer, "package.json"), JSON.stringify({
    name: "aao-governed-crm-update-consumer", private: true, type: "module", version: "1.0.0",
    engines: { node: ">=22.23.4 <23.0.0" },
    scripts: { build: "tsc -p tsconfig.json" },
    dependencies: { "@aao/framework": SDK_VERSION },
    devDependencies: { typescript: "5.8.3", "@types/node": "22.15.3" },
  }, null, 2) + "\n");
  await run("npm", ["install", "--package-lock=true"], consumer, env);
  await run("npm", ["run", "build"], consumer, env);
  const crmModule = await import(pathToFileURL(join(consumer, "dist/reference-crm.js")).href);
  crm = await crmModule.startReferenceCrm({ stateFile: join(consumer, ".aao", "crm", "state.json") });
  env.AAO_REFERENCE_CRM_URL = crm.url;
  const getJson = async (url) => JSON.parse(await (await globalThis.fetch(url)).text());
  const account = async () => getJson(`${crm.url}/accounts/account-001`);
  const metrics = async () => getJson(`${crm.url}/metrics`);
  const before = await account();
  if (before.status !== "pending") throw new Error("Reference CRM did not start with pending account-001");
  const cli = join(consumer, "node_modules/.bin/aao");
  const processA = JSON.parse((await run(cli, ["run", "crm-account-status", "--input", "examples/input.json", "--host", "dist/requester-host.js", "--trust-host", "--run-id", "run-001", "--format", "json"], consumer, env, 3)).stdout);
  if (processA.status !== "WAITING_FOR_APPROVAL") throw new Error("Process A did not wait for approval");
  const afterA = await account();
  const metricsA = await metrics();
  if (afterA.status !== "pending" || metricsA.mutations !== 0) throw new Error("Process A mutated the external account");
  const listed = JSON.parse((await run(cli, ["approvals", "list", "--format", "json"], consumer, env)).stdout);
  const approvalId = listed[0].approvalId;
  const processB = JSON.parse((await run(cli, ["approvals", "approve", approvalId, "--host", "dist/reviewer-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processB.status !== "approved") throw new Error("Process B did not approve");
  const afterB = await account();
  if (afterB.status !== "pending") throw new Error("Process B mutated the external account");
  const processC = JSON.parse((await run(cli, ["resume", "run-001", "--host", "dist/requester-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processC.status !== "COMPLETED") throw new Error(`Process C did not complete: ${JSON.stringify(processC)}`);
  const afterC = await account();
  const metricsC = await metrics();
  if (afterC.status !== "verified" || metricsC.mutations !== 1) throw new Error("Process C did not perform exactly one external mutation");
  const processD = JSON.parse((await run(cli, ["resume", "run-001", "--host", "dist/requester-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processD.status !== "COMPLETED") throw new Error("Process D did not return the completed Run");
  const afterD = await account();
  const metricsD = await metrics();
  if (afterD.status !== "verified" || metricsD.mutations !== 1) throw new Error("Duplicate resume mutated the external account");
  const inspected = JSON.parse((await run(cli, ["runs", "inspect", "run-001", "--format", "json"], consumer, env)).stdout);
  if (!inspected.externalActions?.[0] || inspected.externalActions[0].outcome?.status !== "confirmed") throw new Error("Inspection is missing confirmed external outcome");
  const result = {
    schemaVersion: 1,
    suite: "aao.sprint34.governed-external-execution",
    sourceCommit: commit,
    version: SDK_VERSION,
    passed: true,
    markers: [
      "AAO_APPROVAL_BOUND_EXTERNAL_ACTION_VERIFIED",
      "AAO_EXTERNAL_STATE_MUTATION_VERIFIED",
      "AAO_EXTERNAL_RECOVERY_SAFETY_VERIFIED",
    ],
    processes: { request: processA, review: processB, execute: processC, duplicateResume: processD, inspection: inspected },
    external: { before, afterRequest: afterA, afterReview: afterB, afterExecute: afterC, afterDuplicate: afterD, metricsAfterRequest: metricsA, metricsAfterExecute: metricsC, metricsAfterDuplicate: metricsD },
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write("AAO_APPROVAL_BOUND_EXTERNAL_ACTION_VERIFIED\nAAO_EXTERNAL_STATE_MUTATION_VERIFIED\nAAO_EXTERNAL_RECOVERY_SAFETY_VERIFIED\n");
} finally {
  crm?.server.close();
  server.close();
  rmSync(consumer, { recursive: true, force: true });
}
