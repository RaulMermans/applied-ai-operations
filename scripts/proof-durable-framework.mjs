import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
async function qualifiedRegistry() {
  const directory = join(ROOT, "docs/release/out/sdk");
  if (!existsSync(join(directory, "manifest.json"))) throw new Error("Packed SDK artifacts are required; run pnpm sdk:pack on a clean worktree after build");
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  assertSdkManifest(manifest, new Set(manifest.packageOrder));
  verifyArtifactHashes(manifest, directory);
  if (!manifest.packageOrder.includes("@aao/durability")) throw new Error("SDK closure is missing @aao/durability");
  return startRegistry(manifest, directory);
}

const published = process.argv.includes("--published");
const scope = published ? "@applied-ai-operations" : "@aao";
const server = published ? null : await qualifiedRegistry();
const registry = server ? `http://127.0.0.1:${server.address().port}/` : "https://registry.npmjs.org/";
const consumer = mkdtempSync(join(tmpdir(), "aao-durable-sdk-"));
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? "/tmp",
  NPM_CONFIG_USERCONFIG: join(consumer, ".npmrc"), NPM_CONFIG_CACHE: published ? join(consumer, ".npm-cache") : process.env.npm_config_cache ?? join(process.env.HOME, ".npm"),
  CI: "true", NODE_PATH: "",
};

try {
  writeFileSync(join(consumer, ".npmrc"), `${scope}:registry=${registry}\nregistry=https://registry.npmjs.org/\nengine-strict=true\nignore-scripts=true\nfund=false\naudit=false\n`);
  mkdirSync(join(consumer, "src"), { recursive: true });
  mkdirSync(join(consumer, "workflows"), { recursive: true });
  mkdirSync(join(consumer, "examples"), { recursive: true });
  const source = join(ROOT, "examples/durable-account-update");
  for (const file of ["aao.project.json", "tsconfig.json", "workflows/account-update.yaml", "examples/input.json", "src/shared.ts", "src/requester-host.ts", "src/reviewer-host.ts"]) {
    const contents = readFileSync(join(source, file), "utf8").replaceAll("@aao/", `${scope}/`);
    writeFileSync(join(consumer, file), contents);
  }
  writeFileSync(join(consumer, "package.json"), JSON.stringify({
    name: "aao-durable-account-update-consumer", private: true, type: "module", version: "1.0.0",
    engines: { node: ">=22.23.4 <23.0.0" },
    scripts: { build: "tsc -p tsconfig.json" },
    dependencies: { [`${scope}/framework`]: SDK_VERSION },
    devDependencies: { typescript: "5.8.3", "@types/node": "22.15.3" },
  }, null, 2) + "\n");
  await run("npm", ["install", "--package-lock=true"], consumer, env);
  await run("npm", ["run", "build"], consumer, env);
  const cli = join(consumer, "node_modules/.bin/aao");
  const processA = JSON.parse((await run(cli, ["run", "account-update", "--input", "examples/input.json", "--host", "dist/requester-host.js", "--trust-host", "--run-id", "run-001", "--format", "json"], consumer, env, 3)).stdout);
  if (processA.status !== "WAITING_FOR_APPROVAL" || processA.runId !== "run-001" || processA.durable !== true) throw new Error("Process A did not persist a waiting Run");
  const listed = JSON.parse((await run(cli, ["approvals", "list", "--format", "json"], consumer, env)).stdout);
  if (!Array.isArray(listed) || listed.length !== 1 || listed[0].status !== "pending") throw new Error("Persisted approval listing failed");
  const approvalId = listed[0].approvalId;
  const processB = JSON.parse((await run(cli, ["approvals", "approve", approvalId, "--host", "dist/reviewer-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processB.status !== "approved" || processB.resolvedBy?.id !== "demo.manager") throw new Error("Process B did not persist an authorized approval");
  const processC = JSON.parse((await run(cli, ["resume", "run-001", "--host", "dist/requester-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (processC.status !== "COMPLETED") throw new Error("Process C did not complete the approved Run");
  const again = JSON.parse((await run(cli, ["resume", "run-001", "--host", "dist/requester-host.js", "--trust-host", "--format", "json"], consumer, env)).stdout);
  if (again.status !== "COMPLETED") throw new Error("Duplicate resume did not return the completed Run");
  const drafts = JSON.parse(readFileSync(join(consumer, ".aao/simulated-provider/drafts.json"), "utf8"));
  if (drafts.drafts.length !== 1) throw new Error("Simulated provider recorded a duplicate draft");
  const inspected = JSON.parse((await run(cli, ["runs", "inspect", "run-001", "--format", "json"], consumer, env)).stdout);
  if (inspected.status !== "COMPLETED" || inspected.requester?.id !== "demo.analyst") throw new Error("Run inspection is not authoritative");
  const result = {
    schemaVersion: 1,
    suite: "aao.sprint33.durable-framework",
    registry,
    sourceCommit: commit,
    version: SDK_VERSION,
    passed: true,
    markers: [
      "AAO_PERSISTENT_APPROVALS_VERIFIED",
      "AAO_CROSS_PROCESS_RESUME_VERIFIED",
      "AAO_DURABLE_SDK_CONSUMER_VERIFIED",
    ],
    processes: { request: processA, review: processB, resume: processC, duplicateResume: again, inspection: inspected, simulatedDrafts: drafts },
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write("AAO_PERSISTENT_APPROVALS_VERIFIED\nAAO_CROSS_PROCESS_RESUME_VERIFIED\nAAO_DURABLE_SDK_CONSUMER_VERIFIED\n");
} finally {
  server?.close();
  rmSync(consumer, { recursive: true, force: true });
}
