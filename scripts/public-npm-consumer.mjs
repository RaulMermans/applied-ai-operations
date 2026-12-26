import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { ROOT, SDK_VERSION, npmTag } from "./sdk-package.mjs";
import { PUBLIC_SCOPE } from "./public-npm-package.mjs";
import { startRegistry } from "./sdk-consumer.mjs";

const directory = join(ROOT, "docs/release/out/public-npm");
const npmRegistry = "https://registry.npmjs.org/";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function run(command, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (part) => { stdout += part; });
    child.stderr.on("data", (part) => { stderr += part; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(stdout) :
      reject(new Error(`${command} ${args.slice(0, 3).join(" ")} failed (${code}): ${(stderr || stdout).slice(-1800)}`)));
  });
}

function assertAudit(text, manager) {
  const audit = JSON.parse(text);
  const counts = audit.metadata?.vulnerabilities;
  if (!counts || ["low", "moderate", "high", "critical"].some((level) => counts[level] !== 0)) {
    throw new Error(`${manager} installed runtime audit has unresolved advisories`);
  }
  return counts;
}

async function studioSmoke(cli, cwd, env) {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(cli, ["studio", "--demo", "--port", String(port)], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      let output = "", errors = "";
      const timer = setTimeout(() => reject(new Error(`Public Studio did not start: ${errors.slice(-500)}`)), 25_000);
      child.stdout.on("data", (part) => {
        output += part;
        if (output.includes(`Open http://127.0.0.1:${port}/studio`)) { clearTimeout(timer); resolve(); }
      });
      child.stderr.on("data", (part) => { errors += part; });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Public Studio exited ${code}: ${errors.slice(-500)}`)); });
    });
    const page = await new Promise((resolve, reject) => {
      httpGet(`http://127.0.0.1:${port}/studio`, (response) => {
        let body = "";
        response.on("data", (part) => { body += part; });
        response.on("end", () => resolve({ status: response.statusCode, body }));
      }).on("error", reject);
    });
    if (page.status !== 200 || !page.body.includes("root")) throw new Error("Public Studio frontend was not served");
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5_000);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
}

export async function qualifyPublicNpmConsumer({ allowDirty = false, published = false } = {}) {
  const reportFile = join(ROOT, "docs/release/out", published ? "public-npm-registry.json" : "public-npm-consumer.json");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  if (execFileSync("git", ["status", "--porcelain=v1"], { cwd: ROOT, encoding: "utf8" }).trim() && !allowDirty) {
    throw new Error("Dirty source cannot qualify public npm artifacts");
  }
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  if (manifest.sourceCommit !== sourceCommit || manifest.version !== SDK_VERSION ||
      manifest.scope !== PUBLIC_SCOPE.slice(0, -1) || (!manifest.worktreeClean && !allowDirty) || manifest.artifacts.length !== 20) {
    throw new Error("Stale or incomplete public npm manifest");
  }
  manifest.artifacts.forEach((item) => {
    const path = join(directory, item.file);
    if (sha256(readFileSync(path)) !== item.sha256 || !item.name.startsWith(PUBLIC_SCOPE)) {
      throw new Error(`Public tarball identity mismatch: ${item.name}`);
    }
  });
  const report = { schemaVersion: 1, suite: published ? "aao.public-npm.registry" : "aao.public-npm.consumer", sourceCommit,
    scope: manifest.scope, version: SDK_VERSION, artifacts: manifest.artifacts.map(({ name, sha256 }) => ({ name, sha256 })),
    consumers: [], decision: "PUBLIC_NPM_NOT_VERIFIED" };
  const save = () => writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
  save();
  const server = published ? null : await startRegistry(manifest, directory);
  const registry = server ? `http://127.0.0.1:${server.address().port}/` : npmRegistry;
  try {
    for (const manager of published ? ["npm"] : ["npm", "pnpm"]) {
      const consumer = mkdtempSync(join(tmpdir(), `aao-public-${manager}-`));
      try {
        writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "aao-public-consumer", private: true, type: "module" }));
        writeFileSync(join(consumer, ".npmrc"),
          `@applied-ai-operations:registry=${registry}\nregistry=https://registry.npmjs.org/\nignore-scripts=true\nengine-strict=true\nfund=false\n`);
        const env = { ...process.env, NPM_CONFIG_USERCONFIG: join(consumer, ".npmrc"), NODE_PATH: "",
          npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false" };
        if (published) {
          env.npm_config_cache = join(consumer, ".npm-cache");
          env.npm_config_prefer_online = "true";
        }
        const roots = ["framework", "studio", "control-plane"].map((name) => `${PUBLIC_SCOPE}${name}@${SDK_VERSION}`);
        await run(manager, manager === "npm" ? ["install", "--ignore-scripts", ...roots] : ["add", "--ignore-scripts", ...roots], consumer, env);
        const lock = readFileSync(join(consumer, manager === "npm" ? "package-lock.json" : "pnpm-lock.yaml"), "utf8");
        for (const item of manifest.artifacts) {
          if (!lock.includes(item.name)) throw new Error(`Missing public package from consumer lock: ${item.name}`);
        }
        if (published) {
          const packages = JSON.parse(lock).packages;
          for (const item of manifest.artifacts) {
            const metadata = await globalThis.fetch(new URL(encodeURIComponent(item.name), npmRegistry));
            if (!metadata.ok || (await metadata.json())["dist-tags"]?.[npmTag(SDK_VERSION)] !== SDK_VERSION) {
              throw new Error(`Missing public ${npmTag(SDK_VERSION)} tag for ${item.name}@${SDK_VERSION}`);
            }
            const installed = packages[`node_modules/${item.name}`];
            const expected = createHash("sha512").update(readFileSync(join(directory, item.file))).digest("base64");
            if (installed?.version !== SDK_VERSION || new URL(installed.resolved).origin !== new URL(npmRegistry).origin ||
                installed.integrity !== `sha512-${expected}`) {
              throw new Error(`Public registry source or integrity mismatch: ${item.name}`);
            }
          }
        }
        for (const file of ["read-only.ts", "approved-draft.ts", "case-outbox.ts", "api-contract.ts", "workflow.json", "public-api.mjs"]) {
          const source = readFileSync(join(ROOT, "examples/sdk-consumer", file), "utf8");
          writeFileSync(join(consumer, file), source.replaceAll("@aao/", PUBLIC_SCOPE));
        }
        writeFileSync(join(consumer, "tsconfig.json"), JSON.stringify({ compilerOptions: {
          target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true,
          skipLibCheck: false, outDir: "dist" }, include: ["read-only.ts", "approved-draft.ts", "case-outbox.ts", "api-contract.ts"] }));
        await run("node", [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"], consumer, env);
        const api = await run("node", ["public-api.mjs"], consumer, env);
        if (!api.includes("SDK_PUBLIC_API_OK")) throw new Error(`${manager} public API proof failed`);
        await run("node", ["dist/read-only.js"], consumer, env);
        await run("node", ["dist/approved-draft.js"], consumer, env);
        await run("node", ["dist/case-outbox.js"], consumer, env);
        const cli = join(consumer, "node_modules/.bin/aao");
        await run(cli, ["workflow", "validate", "workflow.json"], consumer, env);
        await run(cli, ["eval", "adapters"], consumer, env);
        await studioSmoke(cli, consumer, env);
        const auditText = await run(manager, manager === "npm" ? ["audit", "--omit=dev", "--json", "--registry=https://registry.npmjs.org/"] : ["audit", "--prod", "--json", "--registry=https://registry.npmjs.org/"], consumer, env);
        const auditCounts = assertAudit(auditText, manager);
        report.consumers.push({ manager, packages: manifest.artifacts.length, typecheck: true,
          publicApi: true, governance: true, cli: true, studio: true, auditCounts, lockSha256: sha256(lock) });
        save();
      } finally {
        rmSync(consumer, { recursive: true, force: true });
      }
    }
    if (published) {
      await run("node", [join(ROOT, "scripts/proof-durable-framework.mjs"), "--published"], ROOT, process.env);
      report.crossProcessResume = true;
    }
    report.decision = published ? "AAO_PUBLIC_NPM_REGISTRY_READY" : "AAO_PUBLIC_NPM_CONSUMER_READY";
  } catch (error) {
    report.decision = "AAO_PUBLIC_NPM_CONSUMER_BLOCKED";
    report.failure = error instanceof Error ? error.message : String(error);
  }
  report.finishedAt = new Date().toISOString();
  save();
  if (server) await new Promise((resolve) => server.close(resolve));
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const published = process.argv.includes("--published");
  const report = await qualifyPublicNpmConsumer({ allowDirty: process.argv.includes("--allow-dirty"), published });
  process.stdout.write(JSON.stringify({ decision: report.decision, sourceCommit: report.sourceCommit,
    consumers: report.consumers.map(({ manager, packages }) => ({ manager, packages })), failure: report.failure }, null, 2) + "\n");
  process.exitCode = report.decision === (published ? "AAO_PUBLIC_NPM_REGISTRY_READY" : "AAO_PUBLIC_NPM_CONSUMER_READY") ? 0 : 1;
}
