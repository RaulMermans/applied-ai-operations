import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { ROOT, SDK_VERSION, assertSdkManifest, verifyArtifactHashes } from "./sdk-package.mjs";
import { isolatedEnv } from "./child-env.mjs";

const shasum = (bytes) => createHash("sha1").update(bytes).digest("hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const tail = (value) => value.split("\n").slice(-20).join("\n").slice(-4000);

function auditInstalledRuntime(packageManager, consumer, env) {
  const args = packageManager === "npm"
    ? ["audit", "--omit=dev", "--json", "--registry=https://registry.npmjs.org/"]
    : ["audit", "--prod", "--json", "--registry=https://registry.npmjs.org/"];
  return new Promise((resolveAudit, reject) => {
    const child = spawn(packageManager, args, { cwd: consumer, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (part) => { stdout += part; if (stdout.length > 20 * 1024 * 1024) child.kill(); });
    child.stderr.on("data", (part) => { stderr += part; if (stderr.length > 20 * 1024 * 1024) child.kill(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (![0, 1].includes(code)) { reject(new Error(`${packageManager} runtime audit did not complete: ${tail(stderr)}`)); return; }
      let report;
      try { report = JSON.parse(stdout); } catch { reject(new Error(`${packageManager} runtime audit did not return valid JSON`)); return; }
      if (packageManager === "npm" ? !report?.metadata?.vulnerabilities || !report?.vulnerabilities : !report?.metadata?.vulnerabilities || !report?.advisories) {
        reject(new Error(`${packageManager} runtime audit evidence is missing`)); return;
      }
      resolveAudit({ tool: packageManager, command: args.join(" "), exitCode: code, timestamp: new Date().toISOString(), registry: "https://registry.npmjs.org/", report });
    });
  });
}

function installedClosure(packageManager, consumer, lock) {
  if (packageManager === "npm") {
    const packages = JSON.parse(lock).packages;
    if (!packages || typeof packages !== "object") throw new Error("npm runtime lock has no package closure");
    return Object.entries(packages).filter(([path, item]) => path.startsWith("node_modules/") && item?.version)
      .map(([path, item]) => ({ name: path.slice(path.lastIndexOf("node_modules/") + 13), version: item.version })).sort((a, b) => a.name.localeCompare(b.name));
  }
  return readdirSync(join(consumer, "node_modules/.pnpm")).flatMap((entry) => {
    const parsed = parsePnpmClosureEntry(entry);
    return parsed ? [parsed] : [];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function parsePnpmClosureEntry(entry) {
  // pnpm appends peer resolutions after the package version, e.g.
  // ai@6.0.220_zod@4.6.7. The greedy name match previously read zod as ai's version.
  const match = /^(@[^+]+\+[^@]+|[^@]+)@([^_]+)(?:_|$)/.exec(entry);
  return match ? { name: match[1].startsWith("@") ? match[1].replace("+", "/") : match[1], version: match[2] } : null;
}

function run(command, args, cwd, env) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolveRun({ stdout, stderr }) :
      reject(new Error(`${command} ${args.join(" ")} exited ${code}\n${tail(stdout + stderr)}`)));
  });
}

function runExpectedExit(command, args, cwd, env, expected) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === expected ? resolveRun({ stdout, stderr }) : reject(new Error(`${command} exited ${code}; expected ${expected}\n${tail(stdout + stderr)}`)));
  });
}

export function startRegistry(manifest, directory) {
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
        dist: { tarball: `http://127.0.0.1:${port}/tarballs/${record.item.file}`, shasum: shasum(record.bytes) },
      } },
    };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(metadata));
  });
  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  });
}

export async function qualifyConsumer(options = {}) {
  const packageManager = options.packageManager ?? "npm";
  if (packageManager !== "npm" && packageManager !== "pnpm") throw new Error("Unsupported consumer package manager");
  const root = options.root ?? ROOT;
  const directory = options.artifacts ?? join(root, "docs/release/out/sdk");
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  assertSdkManifest(manifest, new Set(manifest.packageOrder));
  verifyArtifactHashes(manifest, directory);
  const consumer = mkdtempSync(join(tmpdir(), "aao-sdk-consumer-"));
  let server;
  const started = Date.now();
  try {
    server = await startRegistry(manifest, directory);
    const address = server.address();
    const registry = `http://127.0.0.1:${address.port}/`;
    writeFileSync(join(consumer, ".npmrc"), `@aao:registry=${registry}\nregistry=https://registry.npmjs.org/\nengine-strict=true\nignore-scripts=true\nfund=false\naudit=false\n`);
    writeFileSync(join(consumer, "package.json"), JSON.stringify({
      name: "aao-sdk-consumer-qualification", private: true, type: "module", version: "1.0.0",
      ...(packageManager === "pnpm" ? { packageManager: "pnpm@10.26.0" } : {}),
    }));
    for (const file of ["read-only.ts", "approved-draft.ts", "case-outbox.ts", "api-contract.ts", "workflow.json", "public-api.mjs"]) cpSync(join(root, "examples/sdk-consumer", file), join(consumer, file));
    writeFileSync(join(consumer, "tsconfig.json"), JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, skipLibCheck: false, outDir: "dist" },
      include: ["read-only.ts", "approved-draft.ts", "case-outbox.ts", "api-contract.ts"],
    }));
    const env = isolatedEnv({
      NPM_CONFIG_USERCONFIG: join(consumer, ".npmrc"), NPM_CONFIG_CACHE: process.env.npm_config_cache ?? join(process.env.HOME, ".npm"),
      CI: "true", NODE_PATH: "",
    });
    const steps = [];
    const packageManagerVersion = (await run(packageManager, ["--version"], consumer, env)).stdout.trim();
    const store = join(consumer, ".pnpm-store");
    const installed = packageManager === "npm"
      ? await run("npm", ["install", `@aao/framework@${SDK_VERSION}`, "--package-lock=true"], consumer, env)
      : await run("pnpm", ["add", `@aao/framework@${SDK_VERSION}`, "--store-dir", store], consumer, env);
    steps.push({ id: `${packageManager}.runtime-install`, passed: true, tail: tail(installed.stdout + installed.stderr) });
    const frameworkPath = realpathSync(join(consumer, "node_modules/@aao/framework"));
    if (!frameworkPath.startsWith(consumer + sep)) throw new Error("Consumer framework resolves outside isolated directory");
    if (existsSync(join(consumer, "node_modules/typescript"))) throw new Error("Development TypeScript leaked into runtime installation");
    const lock = readFileSync(join(consumer, packageManager === "npm" ? "package-lock.json" : "pnpm-lock.yaml"), "utf8");
    if (!lock.includes(registry)) throw new Error("Consumer did not resolve AAO packages from loopback registry");
    // The local registry chooses an ephemeral port for each independent run.
    // Canonicalize only that transport address; keep all resolutions and integrity bytes.
    const runtimeLockSha256 = sha256(lock.replaceAll(/http:\/\/127\.0\.0\.1:\d+\//g, "http://127.0.0.1:0/"));
    const runtimeClosure = installedClosure(packageManager, consumer, lock);
    const securityAudit = options.securityAudit ? await auditInstalledRuntime(packageManager, consumer, env) : undefined;
    for (const item of manifest.artifacts) {
      const packagePath = packageManager === "npm"
        ? join(consumer, "node_modules", item.name)
        : join(consumer, "node_modules/.pnpm",
          readdirSync(join(consumer, "node_modules/.pnpm")).find((entry) => entry.startsWith(`${item.name.replace("/", "+")}@${SDK_VERSION}`)) ?? "__missing__",
          "node_modules", item.name);
      const resolved = realpathSync(packagePath);
      if (!resolved.startsWith(consumer + sep)) throw new Error(`External package link: ${item.name}`);
      const installedManifest = JSON.parse(readFileSync(join(resolved, "package.json"), "utf8"));
      if (installedManifest.version !== SDK_VERSION) throw new Error(`Wrong installed version: ${item.name}`);
    }
    const compiler = packageManager === "npm"
      ? await run("npm", ["install", "--save-dev", "typescript@5.8.3", "--package-lock=true"], consumer, env)
      : await run("pnpm", ["add", "-D", "typescript@5.8.3", "--store-dir", store], consumer, env);
    steps.push({ id: `${packageManager}.compiler-install`, passed: true, tail: tail(compiler.stdout + compiler.stderr) });
    const publicApi = await run("node", ["public-api.mjs"], consumer, env);
    if (!publicApi.stdout.includes("SDK_PUBLIC_API_OK")) throw new Error("Packed public API contract failed");
    steps.push({ id: "consumer.public-api", passed: true, evidence: publicApi.stdout.trim() });
    await run(join(consumer, "node_modules/.bin/tsc"), ["-p", "tsconfig.json"], consumer, env);
    steps.push({ id: "consumer.typecheck", passed: true });
    const readOnly = await run("node", ["dist/read-only.js"], consumer, env);
    const approvedDraft = await run("node", ["dist/approved-draft.js"], consumer, env);
    const draftEvidence = JSON.parse(approvedDraft.stdout);
    if (draftEvidence.waiting !== "WAITING_FOR_APPROVAL" || draftEvidence.selfApproval !== "APPROVAL_SELF_APPROVAL_FORBIDDEN" ||
        draftEvidence.secondDecision !== "APPROVAL_ALREADY_RESOLVED" || draftEvidence.completed !== "COMPLETED" || draftEvidence.draftCalls !== 1) {
      throw new Error("Packed approval waitpoint evidence is incomplete");
    }
    steps.push({ id: "consumer.governance", passed: true, evidence: [readOnly.stdout.trim(), approvedDraft.stdout.trim()] });
    const caseOutbox = await run("node", ["dist/case-outbox.js"], consumer, env);
    const caseEvidence = JSON.parse(caseOutbox.stdout);
    if (caseEvidence.waiting !== "WAITING_FOR_APPROVAL" || caseEvidence.lockedField !== "APPROVAL_EDIT_NOT_ALLOWED" || caseEvidence.otherRun !== "WORKSPACE_CROSS_RUN_REFUSED" ||
        caseEvidence.changes.length !== 3 || caseEvidence.completed !== "COMPLETED" || caseEvidence.writes !== 1) {
      throw new Error("Packed Case Workspace and Outbox evidence is incomplete");
    }
    steps.push({ id: "consumer.case-outbox", passed: true, evidence: caseOutbox.stdout.trim() });
    const cli = join(consumer, "node_modules/.bin/aao");
    if (!existsSync(cli)) throw new Error("Missing installed AAO CLI");
    const validation = await run(cli, ["workflow", "validate", "workflow.json"], consumer, env);
    const compilation = await run(cli, ["workflow", "compile", "workflow.json"], consumer, env);
    steps.push({ id: "consumer.cli", passed: true, evidence: { validate: tail(validation.stdout), compile: tail(compilation.stdout) } });
    const adapters = await run(cli, ["eval", "adapters"], consumer, env);
    if (!adapters.stdout.includes("\nPASS\n")) throw new Error("Installed adapter conformance did not pass");
    steps.push({ id: "consumer.cli-adapters", passed: true, evidence: "PASS" });
    const onboardingStarted = Date.now();
    await run(cli, ["init", "aao-onboarding-proof"], consumer, env);
    const project = join(consumer, "aao-onboarding-proof");
    const projectInstall = packageManager === "npm"
      ? await run("npm", ["install", "--package-lock=true"], project, env)
      : await run("pnpm", ["install", "--store-dir", store], project, env);
    steps.push({ id: "project.install", passed: true, evidence: tail(projectInstall.stdout + projectInstall.stderr) });
    await run(packageManager, ["run", "build"], project, env);
    steps.push({ id: "project.host-build", passed: true });
    const projectCli = join(project, "node_modules/.bin/aao");
    let commandStarted = Date.now();
    const doctor = JSON.parse((await run(projectCli, ["doctor", "--format", "json", "--host", "dist/host.js", "--trust-host"], project, env)).stdout);
    const doctorMs = Date.now() - commandStarted;
    if (doctor.status !== "NOT_VERIFIED" || !doctor.workflows.some((item) => item.evidence === "trusted_host_registration")) throw new Error("Trusted host inspection did not attest registrations");
    commandStarted = Date.now();
    const listed = JSON.parse((await run(projectCli, ["workflow", "list", "--format", "json"], project, env)).stdout);
    const listMs = Date.now() - commandStarted;
    if (listed.length !== 1 || listed[0].id !== "account-lookup") throw new Error("Project workflow discovery failed");
    await run(projectCli, ["workflow", "validate", "workflows/account-lookup.yaml"], project, env);
    await run(projectCli, ["workflow", "compile", "workflows/account-lookup.yaml"], project, env);
    commandStarted = Date.now();
    const executed = JSON.parse((await run(projectCli, ["run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json"], project, env)).stdout);
    const executeMs = Date.now() - commandStarted;
    if (executed.status !== "COMPLETED" || executed.outcome !== "completed" || !executed.planFingerprint || !executed.runId) throw new Error("Installed CLI did not complete canonical Framework execution");
    steps.push({ id: "project.onboarding", passed: true, elapsedMs: Date.now() - onboardingStarted, commandLatencyMs: { doctor: doctorMs, list: listMs, run: executeMs }, evidence: { doctor: doctor.status, workflow: listed[0].id, execution: executed.status, runId: executed.runId, fingerprint: executed.planFingerprint } });
    const hostSourceFile = join(project, "src/host.ts");
    const workflowFile = join(project, "workflows/account-lookup.yaml");
    const manifestFile = join(project, "aao.project.json");
    const originalHost = readFileSync(hostSourceFile, "utf8");
    const originalWorkflow = readFileSync(workflowFile, "utf8");
    const originalManifest = readFileSync(manifestFile, "utf8");
    const marker = join(project, "handler-invoked.txt");
    const instrumented = originalHost.replace(
      "const query = (input as { query: string }).query;",
      'await import("node:fs").then(({ writeFileSync }) => writeFileSync("handler-invoked.txt", "called"));\n    const query = (input as { query: string }).query;',
    );
    if (instrumented === originalHost) throw new Error("Starter host instrumentation could not be applied");
    const deniedHost = instrumented.replace('bindings: [{ id: "demo.binding", actorId: "demo.analyst", roleId: "analyst", status: "active" }]', "bindings: []");
    if (deniedHost === instrumented) throw new Error("Starter denial fixture could not be applied");
    writeFileSync(hostSourceFile, deniedHost);
    await run(packageManager, ["run", "build"], project, env);
    const denied = JSON.parse((await runExpectedExit(projectCli, ["run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json"], project, env, 4)).stdout);
    if (denied.status !== "FAILED" || existsSync(marker)) throw new Error("Unauthorized installed CLI Run reached the handler");
    steps.push({ id: "project.unauthorized", passed: true, evidence: { status: denied.status, failureCode: denied.failureCode, handlerInvocations: 0 } });
    writeFileSync(hostSourceFile, instrumented);
    writeFileSync(workflowFile, `schemaVersion: 1\nid: account-lookup\nversion: "1.0.0"\nname: Approval gated lookup\nentryNodeId: approve\nnodes:\n  - id: approve\n    kind: approval\n    config:\n      subjectStateKey: request\n      permissionClasses: [read_only]\n      requiredApproverRoleIds: [analyst]\n  - id: lookup\n    kind: tool\n    config:\n      toolRef: { id: demo.account.lookup, version: "1.0.0" }\n      inputStateKey: request\n      resultStateKey: accounts\n  - id: done\n    kind: final_output\n    config: {}\nedges:\n  - { sourceNodeId: approve, targetNodeId: lookup }\n  - { sourceNodeId: lookup, targetNodeId: done }\n`);
    await run(packageManager, ["run", "build"], project, env);
    const waiting = JSON.parse((await runExpectedExit(projectCli, ["run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json"], project, env, 3)).stdout);
    if (waiting.status !== "WAITING_FOR_APPROVAL" || waiting.outcome !== "waiting_for_approval" || existsSync(marker)) throw new Error("Installed CLI approval wait invoked a gated handler");
    steps.push({ id: "project.approval-wait", passed: true, evidence: { status: waiting.status, handlerInvocations: 0, continuation: waiting.continuation } });
    writeFileSync(workflowFile, originalWorkflow);
    const externalHost = instrumented.replace('permissionClasses: ["read_only"] },', 'permissionClasses: ["external_side_effect"] },');
    if (externalHost === instrumented) throw new Error("Starter unsupported-class fixture could not be applied");
    writeFileSync(hostSourceFile, externalHost);
    await run(packageManager, ["run", "build"], project, env);
    const unsupported = JSON.parse((await runExpectedExit(projectCli, ["run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host", "--format", "json"], project, env, 5)).stdout);
    if (unsupported.status !== "FAILED" || unsupported.failureCode !== "RUNTIME_PREFLIGHT_FAILED" || existsSync(marker)) throw new Error("Unsupported installed CLI Tool reached the handler");
    steps.push({ id: "project.unsupported-class", passed: true, evidence: { status: unsupported.status, failureCode: unsupported.failureCode, handlerInvocations: 0 } });
    writeFileSync(manifestFile, originalManifest.replace('"schemaVersion": 1', '"schemaVersion": 2'));
    const malformed = await runExpectedExit(projectCli, ["run", "account-lookup", "--input", "examples/input.json", "--host", "dist/host.js", "--trust-host"], project, env, 2);
    if (!malformed.stderr.includes("PROJECT_MANIFEST_INVALID") || existsSync(marker)) throw new Error("Malformed project was not blocked before host execution");
    steps.push({ id: "project.malformed", passed: true, evidence: { exitCode: 2, handlerInvocations: 0 } });
    return {
      passed: true, packageManager, packageManagerVersion, registry, isolatedRoot: consumer, rootNodeModulesInherited: false,
      workspaceResolution: false, installedPackages: manifest.artifacts.map((item) => item.name),
      runtimeLockSha256, runtimeClosure, ...(securityAudit ? { securityAudit } : {}),
      elapsedMs: Date.now() - started, steps,
    };
  } finally {
    server?.close();
    if (!options.keepConsumer) rmSync(consumer, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = await qualifyConsumer({ keepConsumer: process.argv.includes("--keep-consumer"), packageManager: process.argv.includes("--pnpm") ? "pnpm" : "npm" });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.stdout.write("SDK_INDEPENDENT_CONSUMER_OK\n");
  } catch (error) {
    process.stderr.write(String(error instanceof Error ? error.message : error) + "\n");
    process.exitCode = 1;
  }
}
