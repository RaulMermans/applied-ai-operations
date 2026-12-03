import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, SDK_VERSION } from "./sdk-package.mjs";
import { assertCurrentSdkReport, gitSource } from "./release-verify-sdk.mjs";
import { qualifyConsumer } from "./sdk-consumer.mjs";

export const SECURITY_VERDICTS = Object.freeze({ PASS: "SDK_SECURITY_PASS", BLOCKED: "SDK_SECURITY_BLOCKED", NOT_VERIFIED: "SDK_SECURITY_NOT_VERIFIED" });
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const output = join(ROOT, "docs/release/out/sdk-security.json");
const evidenceDirectory = join(ROOT, "docs/release/out/sdk-security");

export function uniqueAdvisories(tool, audit) {
  const found = new Map();
  if (tool === "npm") {
    for (const [name, finding] of Object.entries(audit?.vulnerabilities ?? {})) {
      for (const via of finding.via ?? []) {
        if (typeof via !== "object" || via === null) continue;
        const id = /GHSA-[a-z0-9-]+/i.exec(via.url ?? "")?.[0] ?? via.name ?? "UNKNOWN";
        const key = `${id}:${name}`;
        found.set(key, { id, package: name, severity: via.severity ?? finding.severity, title: via.title ?? "", status: "unresolved" });
      }
    }
  } else {
    for (const advisory of Object.values(audit?.advisories ?? {})) {
      const id = advisory.github_advisory_id ?? advisory.url?.match(/GHSA-[a-z0-9-]+/i)?.[0] ?? "UNKNOWN";
      const name = advisory.module_name ?? "UNKNOWN";
      found.set(`${id}:${name}`, { id, package: name, severity: advisory.severity, title: advisory.title ?? "", status: "unresolved" });
    }
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id) || a.package.localeCompare(b.package));
}

export function decideSecurity(report, sdk, now = Date.now()) {
  if (report?.schemaVersion !== 1 || report?.suite !== "aao.sdk.security" || !sdk ||
      report.sourceCommit !== sdk.sourceCommit || report.version !== sdk.version ||
      report.manifestSha256 !== sdk.manifestSha256 || !Array.isArray(report.consumers) || report.consumers.length !== 2 ||
      !Array.isArray(report.exceptions) || report.exceptions.length !== 0 ||
      !["npm", "pnpm"].every((manager) => {
        const item = report.consumers.find((entry) => entry.packageManager === manager);
        return item && item.runtimeLockSha256 === sdk.consumer?.[manager]?.runtimeLockSha256 &&
          /^[a-f0-9]{64}$/.test(item.auditSha256) && Array.isArray(item.runtimeClosure) && item.runtimeClosure.length > 0 &&
          item.registry === "https://registry.npmjs.org/" && item.auditExitCode >= 0 && item.auditExitCode <= 1 &&
          item.auditCounts && ["low", "moderate", "high", "critical"].every((level) => Number.isSafeInteger(item.auditCounts[level]) && item.auditCounts[level] >= 0) &&
          ((Object.values(item.auditCounts).reduce((sum, count) => sum + count, 0) === 0) === (item.auditExitCode === 0)) &&
          Number.isFinite(Date.parse(item.auditedAt)) && now - Date.parse(item.auditedAt) >= 0 && now - Date.parse(item.auditedAt) <= 24 * 60 * 60 * 1000 &&
          Array.isArray(item.advisories) && (Object.values(item.auditCounts).every((count) => count === 0) || item.advisories.length > 0);
      })) return SECURITY_VERDICTS.NOT_VERIFIED;
  // Exceptions require a separate explicit authorization mechanism. None is automatic.
  if (report.consumers.some((item) => item.advisories.length > 0)) return SECURITY_VERDICTS.BLOCKED;
  return SECURITY_VERDICTS.PASS;
}

export async function runSecurity() {
  const report = { schemaVersion: 1, suite: "aao.sdk.security", sourceCommit: null, version: SDK_VERSION,
    artifactManifest: "docs/release/out/sdk/manifest.json", manifestSha256: null,
    auditRegistry: "https://registry.npmjs.org/", startedAt: new Date().toISOString(),
    consumers: [], exceptions: [], residualRisk: [], verdict: SECURITY_VERDICTS.NOT_VERIFIED };
  const save = () => writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  mkdirSync(evidenceDirectory, { recursive: true });
  save(); // invalidate stale success before contacting the registry
  try {
    const source = gitSource(ROOT);
    if (!source.worktreeClean) throw new Error("Security evidence requires clean source");
    report.sourceCommit = source.sourceCommit;
    const sdk = assertCurrentSdkReport(JSON.parse(readFileSync(join(ROOT, "docs/release/out/sdk-verify.json"), "utf8")), ROOT);
    const manifestSha256 = sha256(readFileSync(join(ROOT, "docs/release/out/sdk/manifest.json")));
    report.manifestSha256 = manifestSha256;
    const expected = { ...sdk, manifestSha256 };
    for (const packageManager of ["npm", "pnpm"]) {
      const consumer = await qualifyConsumer({ packageManager, securityAudit: true });
      const audit = consumer.securityAudit;
      const bytes = JSON.stringify(audit.report, null, 2) + "\n";
      writeFileSync(join(evidenceDirectory, `${packageManager}.json`), bytes);
      report.consumers.push({ packageManager, auditToolVersion: consumer.packageManagerVersion, auditedAt: audit.timestamp,
        registry: audit.registry, auditCommand: audit.command, auditExitCode: audit.exitCode,
        auditCounts: audit.report.metadata.vulnerabilities,
        auditSha256: sha256(bytes), runtimeLockSha256: consumer.runtimeLockSha256,
        runtimeClosure: consumer.runtimeClosure, advisories: uniqueAdvisories(packageManager, audit.report) });
      save();
    }
    if (gitSource(ROOT).sourceCommit !== source.sourceCommit || !gitSource(ROOT).worktreeClean) throw new Error("Source changed during security audit");
    for (const item of report.consumers) {
      if (sha256(readFileSync(join(evidenceDirectory, `${item.packageManager}.json`))) !== item.auditSha256) throw new Error("Audit evidence integrity mismatch");
    }
    report.verdict = decideSecurity(report, expected);
    report.residualRisk = [...new Set(report.consumers.flatMap((item) => item.advisories.map((advisory) => advisory.id)))].sort();
    report.finishedAt = new Date().toISOString();
    save();
  } catch (error) {
    report.verdict = SECURITY_VERDICTS.NOT_VERIFIED;
    report.failure = error instanceof Error ? error.message.slice(0, 500) : "Security audit failed";
    report.finishedAt = new Date().toISOString();
    save();
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = await runSecurity();
  process.stdout.write(JSON.stringify({ verdict: report.verdict, sourceCommit: report.sourceCommit, version: report.version,
    findings: report.consumers.map((item) => ({ packageManager: item.packageManager, advisories: item.advisories.length })), failure: report.failure }, null, 2) + "\n");
  process.exitCode = report.verdict === SECURITY_VERDICTS.PASS ? 0 : 1;
}
