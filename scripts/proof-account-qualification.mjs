import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ROOT, SDK_VERSION, assertSdkManifest, verifyArtifactHashes } from "./sdk-package.mjs";
import { isolatedEnv } from "./child-env.mjs";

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

async function startRegistry(records) {
  const packages = new Map(records.map((record) => [record.packageJson.name, record]));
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
      _id: pathname, name: pathname, "dist-tags": { latest: record.packageJson.version },
      versions: { [record.packageJson.version]: {
        ...record.packageJson,
        dist: { tarball: `http://127.0.0.1:${port}/tarballs/${record.item.file}`, shasum: sha1(record.bytes) },
      } },
    };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(metadata));
  });
  await new Promise((resolveServer, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolveServer()); });
  return server;
}

function packOptionalIntegration(output) {
  const source = join(ROOT, "packages/integration-espocrm");
  if (!existsSync(join(source, "dist/index.js"))) throw new Error("Build @aao/integration-espocrm before packing");
  const staging = mkdtempSync(join(tmpdir(), "aao-espocrm-pack-"));
  cpSync(join(source, "dist"), join(staging, "dist"), { recursive: true });
  cpSync(join(source, "README.md"), join(staging, "README.md"));
  cpSync(join(ROOT, "LICENSE"), join(staging, "LICENSE"));
  const release = {
    name: "@aao/integration-espocrm",
    version: SDK_VERSION,
    description: "Optional EspoCRM qualification Tools. Not part of the Framework closure.",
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
  const file = basename(packed.split("\n").at(-1));
  const bytes = readFileSync(join(output, file));
  return { item: { file, name: release.name }, bytes, packageJson: release };
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const directory = join(ROOT, "docs/release/out/sdk");
if (!existsSync(join(directory, "manifest.json"))) throw new Error("Packed SDK artifacts are required; run pnpm sdk:pack on a clean worktree after build");
const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
assertSdkManifest(manifest, new Set(manifest.packageOrder));
verifyArtifactHashes(manifest, directory);

const extra = packOptionalIntegration(directory);
const records = manifest.artifacts.map((item) => {
  const bytes = readFileSync(join(directory, item.file));
  const packageJson = JSON.parse(execFileSync("tar", ["-xOf", join(directory, item.file), "package/package.json"], { encoding: "utf8" }));
  return { item, bytes, packageJson };
});
records.push(extra);

const consumer = mkdtempSync(join(tmpdir(), "aao-qual-sdk-"));
const server = await startRegistry(records);
const address = server.address();
const registry = `http://127.0.0.1:${address.port}/`;
const env = isolatedEnv({
  NPM_CONFIG_USERCONFIG: join(consumer, ".npmrc"), NPM_CONFIG_CACHE: process.env.npm_config_cache ?? join(process.env.HOME, ".npm"),
  CI: "true", NODE_PATH: "",
  AAO_FIXTURE_CRM_STATE: join(consumer, ".aao", "crm", "state.json"),
  AAO_MODEL_PROVIDER: "scripted",
});

try {
  writeFileSync(join(consumer, ".npmrc"), `@aao:registry=${registry}\nregistry=https://registry.npmjs.org/\nengine-strict=true\nignore-scripts=true\nfund=false\naudit=false\n`);
  mkdirSync(join(consumer, "src"), { recursive: true });
  mkdirSync(join(consumer, "workflows"), { recursive: true });
  mkdirSync(join(consumer, "examples"), { recursive: true });
  const source = join(ROOT, "examples/account-qualification");
  for (const file of [
    "aao.project.json", "tsconfig.json", "workflows/account-qualification.yaml", "workflows/account-qualification-auto-resume.yaml", "examples/input.json",
    "src/execution-mode.ts", "src/backend.ts", "src/host.ts", "src/requester-host.ts", "src/reviewer-host.ts", "src/executors.ts", "src/fixture-crm.ts",
    "src/live-model.ts", "src/model-request.ts", "src/scripted-model.ts", "src/workflow.ts", "src/workspace.ts",
  ]) {
    cpSync(join(source, file), join(consumer, file));
  }
  writeFileSync(join(consumer, "package.json"), JSON.stringify({
    name: "aao-account-qualification-consumer", private: true, type: "module", version: "1.0.0",
    engines: { node: ">=22.23.4 <23.0.0" },
    scripts: { build: "tsc -p tsconfig.json" },
    dependencies: { "@aao/framework": SDK_VERSION, "@aao/integration-espocrm": SDK_VERSION },
    devDependencies: { typescript: "5.8.3", "@types/node": "22.15.3" },
  }, null, 2) + "\n");
  await run("npm", ["install", "--package-lock=true"], consumer, env);
  await run("npm", ["run", "build"], consumer, env);
  const crmState = () => existsSync(env.AAO_FIXTURE_CRM_STATE) ? JSON.parse(readFileSync(env.AAO_FIXTURE_CRM_STATE, "utf8")) : { accounts: {}, puts: 0 };
  const cli = join(consumer, "node_modules/.bin/aao");
  const processA = JSON.parse((await run(cli, ["run", "account-qualification", "--input", "examples/input.json", "--host", "dist/requester-host.js", "--trust-host", "--run-id", "run-001", "--format", "json"], consumer, env, 3)).stdout);
  if (processA.status !== "WAITING_FOR_APPROVAL") throw new Error(`Process A did not wait: ${JSON.stringify(processA)}`);
  const afterA = crmState();
  if (afterA.accounts.acc001?.type !== "Customer" || afterA.puts !== 0) throw new Error("Process A mutated the fixture account");
  const listed = JSON.parse((await run(cli, ["approvals", "list", "--format", "json"], consumer, env)).stdout);
  const approvalId = listed[0].approvalId;
  const processB = JSON.parse((await run(cli, ["approvals", "approve", approvalId, "--host", "dist/reviewer-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processB.status !== "approved") throw new Error("Process B did not approve");
  const afterB = crmState();
  if (afterB.accounts.acc001?.type !== "Customer") throw new Error("Process B mutated the fixture account");
  const processC = JSON.parse((await run(cli, ["resume", "run-001", "--host", "dist/requester-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processC.status !== "COMPLETED") throw new Error(`Process C did not complete: ${JSON.stringify(processC)}`);
  const afterC = crmState();
  if (afterC.accounts.acc001?.type !== "Partner" || afterC.puts !== 1) throw new Error("Process C did not apply exactly one qualification change");
  const processD = JSON.parse((await run(cli, ["resume", "run-001", "--host", "dist/requester-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processD.status !== "COMPLETED") throw new Error("Process D did not return the completed Run");
  const afterD = crmState();
  if (afterD.accounts.acc001?.type !== "Partner" || afterD.puts !== 1) throw new Error("Duplicate resume mutated the account");
  const inspected = JSON.parse((await run(cli, ["runs", "inspect", "run-001", "--format", "json"], consumer, env)).stdout);
  if (inspected.externalActions?.[0]?.outcome?.status !== "confirmed") throw new Error("Inspection is missing confirmed external outcome");
  const result = {
    schemaVersion: 1,
    suite: "aao.sprint35.account-qualification",
    sourceCommit: commit,
    version: SDK_VERSION,
    passed: true,
    liveVerified: false,
    provider: "fixture",
    model: "scripted-qualification",
    markers: ["AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED", "SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED"],
    processes: { request: processA, review: processB, execute: processC, duplicateResume: processD, inspection: inspected },
    external: { afterRequest: afterA, afterReview: afterB, afterExecute: afterC, afterDuplicate: afterD },
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  for (const marker of result.markers) process.stdout.write(`${marker}\n`);
} finally {
  server.close();
  rmSync(consumer, { recursive: true, force: true });
}
