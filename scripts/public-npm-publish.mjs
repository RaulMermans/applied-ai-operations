import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, SDK_VERSION } from "./sdk-package.mjs";
import { PUBLIC_SCOPE } from "./public-npm-package.mjs";

const REGISTRY = "https://registry.npmjs.org/";
const directory = join(ROOT, "docs/release/out/public-npm");
const reportFile = join(ROOT, "docs/release/out/public-npm-publish.json");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const integrity = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

function command(tool, args) {
  const result = spawnSync(tool, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: "true", npm_config_update_notifier: "false" } });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error };
}

function required(tool, args) {
  const result = command(tool, args);
  if (result.code !== 0) throw new Error(`${tool} ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.error?.message || "").slice(-500)}`);
  return result.stdout.trim();
}

function registryIntegrity(name) {
  const result = command("npm", ["view", `${name}@${SDK_VERSION}`, "dist.integrity", "--json", `--registry=${REGISTRY}`]);
  if (result.code !== 0) {
    if (/E404|404 Not Found/.test(result.stderr)) return null;
    throw new Error(`Could not check registry identity for ${name}: ${result.stderr.slice(-500)}`);
  }
  return JSON.parse(result.stdout);
}

function preflight() {
  const sourceCommit = required("git", ["rev-parse", "HEAD"]);
  if (required("git", ["status", "--porcelain=v1"])) throw new Error("Publishing requires clean committed source");
  const reports = [
    ["sdk-verify.json", "decision", "AAO_SDK_RELEASE_CANDIDATE_READY"],
    ["sdk-security.json", "verdict", "SDK_SECURITY_PASS"],
    ["studio-security.json", "verdict", "AAO_STUDIO_SECURITY_PASS"],
    ["public-npm-consumer.json", "decision", "AAO_PUBLIC_NPM_CONSUMER_READY"],
  ];
  for (const [file, field, expected] of reports) {
    const report = json(join(ROOT, "docs/release/out", file));
    if (report.sourceCommit !== sourceCommit || report[field] !== expected) throw new Error(`Stale or failed release gate: ${file}`);
    if (file.includes("security") || file === "public-npm-consumer.json") {
      if (!Number.isFinite(Date.parse(report.finishedAt)) || Date.now() - Date.parse(report.finishedAt) > 24 * 60 * 60 * 1000) {
        throw new Error(`Stale security or consumer evidence: ${file}`);
      }
    }
  }
  const manifest = json(join(directory, "manifest.json"));
  if (manifest.sourceCommit !== sourceCommit || !manifest.worktreeClean || manifest.version !== SDK_VERSION ||
      manifest.scope !== PUBLIC_SCOPE.slice(0, -1) || manifest.artifacts.length !== 20) {
    throw new Error("Stale or incomplete public npm manifest");
  }
  for (const item of manifest.artifacts) {
    if (!item.name.startsWith(PUBLIC_SCOPE) || sha256(readFileSync(join(directory, item.file))) !== item.sha256) {
      throw new Error(`Public artifact hash or name mismatch: ${item.name}`);
    }
  }
  const user = required("npm", ["whoami", `--registry=${REGISTRY}`]);
  const members = JSON.parse(required("npm", ["org", "ls", "applied-ai-operations", user, "--json", `--registry=${REGISTRY}`]));
  if (!members[user] || !["owner", "admin"].includes(members[user])) throw new Error(`npm account ${user} cannot publish in ${PUBLIC_SCOPE}`);
  return { sourceCommit, manifest, user };
}

export function publishPublicNpm() {
  const { sourceCommit, manifest, user } = preflight();
  const report = { schemaVersion: 1, suite: "aao.public-npm.publish", sourceCommit,
    scope: manifest.scope, version: SDK_VERSION, tag: "alpha", publisher: user,
    startedAt: new Date().toISOString(), status: "IN_PROGRESS", published: [], skipped: [] };
  const save = () => writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
  save();
  try {
    for (const item of manifest.artifacts) {
      const expected = integrity(readFileSync(join(directory, item.file)));
      const existing = registryIntegrity(item.name);
      if (existing !== null) {
        if (existing !== expected) throw new Error(`Existing npm version differs from candidate: ${item.name}@${SDK_VERSION}`);
        report.skipped.push(item.name);
        save();
        continue;
      }
      const result = command("npm", ["publish", join(directory, item.file), "--access=public", "--tag=alpha", "--ignore-scripts", `--registry=${REGISTRY}`]);
      if (result.code !== 0) throw new Error(`npm publish failed for ${item.name}: ${result.stderr.slice(-700)}`);
      if (registryIntegrity(item.name) !== expected) throw new Error(`Published npm integrity did not match: ${item.name}`);
      report.published.push(item.name);
      save();
    }
    report.status = "PUBLIC_NPM_ALPHA_PUBLISHED";
  } catch (error) {
    report.status = "PUBLIC_NPM_PUBLICATION_BLOCKED";
    report.failure = error instanceof Error ? error.message : String(error);
  }
  report.finishedAt = new Date().toISOString();
  save();
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    if (process.argv.includes("--preflight")) {
      const { sourceCommit, manifest, user } = preflight();
      process.stdout.write(JSON.stringify({ status: "PUBLIC_NPM_PREFLIGHT_READY", sourceCommit,
        artifacts: manifest.artifacts.length, scope: manifest.scope, publisher: user }, null, 2) + "\n");
      process.exit(0);
    }
    const report = publishPublicNpm();
    process.stdout.write(JSON.stringify({ status: report.status, sourceCommit: report.sourceCommit,
      published: report.published.length, skipped: report.skipped.length, failure: report.failure }, null, 2) + "\n");
    process.exitCode = report.status === "PUBLIC_NPM_ALPHA_PUBLISHED" ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
