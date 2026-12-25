import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, SDK_VERSION, assertSdkManifest, distributionGraph, verifyArtifactHashes } from "./sdk-package.mjs";
import { qualifyConsumer } from "./sdk-consumer.mjs";

export const REPORT_SUITE = "aao.release.verify.sdk";
export const DECISIONS = Object.freeze({
  READY: "AAO_SDK_RELEASE_CANDIDATE_READY",
  BLOCKED: "AAO_SDK_RELEASE_CANDIDATE_BLOCKED",
  NOT_VERIFIED: "AAO_SDK_RELEASE_CANDIDATE_NOT_VERIFIED",
});
const SHA = /^[0-9a-f]{40}$/;
const REQUIRED_STEPS = [
  "git.preflight", "environment.pnpm", "environment.npm", "local-v1.release", "local-v1.report",
  "sdk.package", "sdk.manifest", "sdk.consumer.npm", "sdk.consumer.pnpm", "sdk.docs", "git.postflight",
];
const outPath = (root) => join(root, "docs/release/out/sdk-verify.json");
const trim = (value) => String(value ?? "").trim().split("\n").slice(-12).join("\n").slice(-3000);

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Git metadata unavailable: ${args.join(" ")}`);
  return result.stdout.trim();
}

export function gitSource(root = ROOT) {
  const sourceCommit = git(root, ["rev-parse", "HEAD"]);
  if (!SHA.test(sourceCommit)) throw new Error("Invalid source commit");
  return {
    sourceCommit, branch: git(root, ["branch", "--show-current"]) || process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || "HEAD",
    worktreeClean: git(root, ["status", "--porcelain=v1"]) === "",
  };
}

export function assertReportIdentity(report, source) {
  if (report?.suite !== REPORT_SUITE || report?.schemaVersion !== 1 || report?.decision !== DECISIONS.READY ||
      report.sourceCommit !== source.sourceCommit || !source.worktreeClean || report.worktreeClean !== true ||
      !Array.isArray(report.steps) || report.steps.length !== REQUIRED_STEPS.length ||
      report.steps.some((step) => !step.passed) ||
      REQUIRED_STEPS.some((id) => report.steps.filter((step) => step.id === id).length !== 1)) {
    throw new Error("Stale or invalid SDK qualification report");
  }
  return report;
}

export function assertCurrentSdkReport(report, root = ROOT) {
  const source = gitSource(root);
  assertReportIdentity(report, source);
  const directory = join(root, "docs/release/out/sdk");
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  assertSdkManifest(manifest, new Set(distributionGraph(root).order));
  if (manifest.sourceCommit !== source.sourceCommit || !manifest.worktreeClean) throw new Error("SDK manifest does not match clean source");
  if (JSON.stringify(report.artifacts) !== JSON.stringify(manifest.artifacts) ||
      JSON.stringify(report.edges) !== JSON.stringify(manifest.edges) ||
      !report.consumer?.npm?.passed || !report.consumer?.pnpm?.passed) throw new Error("SDK report evidence does not match qualified artifacts");
  verifyArtifactHashes(manifest, directory);
  return report;
}

export async function runVerify(options = {}) {
  const root = options.root ?? ROOT;
  const startedAt = new Date().toISOString();
  let source = { sourceCommit: null, branch: null, worktreeClean: false };
  const steps = [];
  const report = {
    schemaVersion: 1, suite: REPORT_SUITE, sourceCommit: null, branch: null, worktreeClean: false,
    decision: DECISIONS.NOT_VERIFIED, startedAt, finishedAt: null,
    environment: { node: process.version, pnpm: null, npm: null },
    version: SDK_VERSION, artifacts: [], edges: [], steps,
    consumer: null, limitations: [
      "Public npm namespace ownership and publication rights are unverified.",
      "The packed consumer uses AI SDK 6 on Node 22; live model providers remain unverified.",
      "Dependency advisories are qualified separately by pnpm release:verify:security; this offline verdict does not imply publication eligibility.",
      "External CRM mutation and public publication are outside this qualification. Persistent Framework Approvals are qualified separately by pnpm proof:durable-framework.",
    ],
  };
  const write = () => {
    const file = outPath(root), temporary = `${file}.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(report, null, 2) + "\n");
    renameSync(temporary, file);
  };
  const fail = (decision, error) => {
    report.decision = decision;
    report.finishedAt = new Date().toISOString();
    report.steps.push({ id: "qualification.failure", passed: false, detail: trim(error instanceof Error ? error.message : error) });
    write();
    return report;
  };
  write(); // invalidate any old success before a gate starts
  try {
    source = gitSource(root);
    Object.assign(report, source);
    if (!source.worktreeClean) return fail(DECISIONS.NOT_VERIFIED, "Dirty source cannot be qualified");
    steps.push({ id: "git.preflight", passed: true, sourceCommit: source.sourceCommit, branch: source.branch });
    const run = (id, command, args) => {
      const result = spawnSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 20 * 1024 * 1024, env: { ...process.env } });
      const passed = result.status === 0;
      steps.push({ id, passed, command: [command, ...args].join(" "), exitCode: result.status, tail: trim((result.stdout ?? "") + (result.stderr ?? "")) });
      write();
      if (!passed) throw new Error(`${id} failed: ${trim((result.stdout ?? "") + (result.stderr ?? ""))}`);
      return result;
    };
    report.environment.pnpm = run("environment.pnpm", "pnpm", ["--version"]).stdout.trim();
    report.environment.npm = run("environment.npm", "npm", ["--version"]).stdout.trim();
    run("local-v1.release", "pnpm", ["release:verify:local-v1"]);
    const local = JSON.parse(readFileSync(join(root, "docs/release/out/latest-verify.json"), "utf8"));
    if (local.decision !== "LOCAL_V1_READY" || local.sourceCommit !== source.sourceCommit ||
        local.steps.some((step) => !step.passed)) throw new Error("Local V1 report is not current and ready");
    if (local.skipBenchmarks) report.limitations.push("Local V1 benchmarks were skipped by the CI environment.");
    steps.push({ id: "local-v1.report", passed: true, gateCount: local.steps.length });
    run("sdk.package", "node", ["scripts/sdk-package.mjs"]);
    const artifactDirectory = join(root, "docs/release/out/sdk");
    const manifest = JSON.parse(readFileSync(join(artifactDirectory, "manifest.json"), "utf8"));
    const graph = distributionGraph(root);
    assertSdkManifest(manifest, new Set(graph.order));
    if (JSON.stringify(manifest.packageOrder) !== JSON.stringify(graph.order) ||
        JSON.stringify(manifest.edges) !== JSON.stringify(graph.edges)) throw new Error("SDK dependency graph mismatch");
    if (manifest.sourceCommit !== source.sourceCommit || !manifest.worktreeClean) throw new Error("SDK manifest source mismatch");
    verifyArtifactHashes(manifest, artifactDirectory);
    Object.assign(report, { artifacts: manifest.artifacts, edges: manifest.edges });
    steps.push({ id: "sdk.manifest", passed: true, artifactCount: manifest.artifacts.length });
    write();
    const npmConsumer = await qualifyConsumer({ root, artifacts: artifactDirectory });
    steps.push({ id: "sdk.consumer.npm", passed: npmConsumer.passed, elapsedMs: npmConsumer.elapsedMs });
    write();
    const pnpmConsumer = await qualifyConsumer({ root, artifacts: artifactDirectory, packageManager: "pnpm" });
    report.consumer = { npm: npmConsumer, pnpm: pnpmConsumer };
    steps.push({ id: "sdk.consumer.pnpm", passed: pnpmConsumer.passed, elapsedMs: pnpmConsumer.elapsedMs });
    write();
    for (const path of [
      "docs/release/sdk-distribution.md", "docs/release/sdk-installation.md", "docs/framework/public-api.md",
      "docs/README.md", "docs/guides/concepts.md", "docs/framework/quickstart.md", "docs/release/sdk-qualification.md", "docs/archive/sprints/sprint-31-completion.md", "docs/roadmap/flagship-v1.md",
    ]) if (!existsSync(join(root, path))) throw new Error(`Missing SDK documentation: ${path}`);
    steps.push({ id: "sdk.docs", passed: true });
    const after = gitSource(root);
    if (after.sourceCommit !== source.sourceCommit || !after.worktreeClean) throw new Error("Source changed during qualification");
    steps.push({ id: "git.postflight", passed: true, sourceCommit: after.sourceCommit });
    report.finishedAt = new Date().toISOString();
    report.decision = DECISIONS.READY;
    write();
    assertCurrentSdkReport(report, root);
    return report;
  } catch (error) {
    return fail(source.sourceCommit ? DECISIONS.BLOCKED : DECISIONS.NOT_VERIFIED, error);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = await runVerify();
  process.stdout.write(JSON.stringify({ decision: report.decision, sourceCommit: report.sourceCommit, steps: report.steps.map(({ id, passed }) => ({ id, passed })) }, null, 2) + "\n");
  process.stdout.write(report.decision + "\n");
  process.exitCode = report.decision === DECISIONS.READY ? 0 : 1;
}
