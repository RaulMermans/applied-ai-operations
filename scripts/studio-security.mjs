import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, SDK_VERSION } from "./sdk-package.mjs";
import { gitSource } from "./release-verify-sdk.mjs";
import { uniqueAdvisories } from "./sdk-security.mjs";
import { isolatedEnv } from "./child-env.mjs";

export const STUDIO_SECURITY_VERDICTS = Object.freeze({
  PASS: "AAO_STUDIO_SECURITY_PASS",
  BLOCKED: "AAO_STUDIO_SECURITY_BLOCKED",
  NOT_VERIFIED: "AAO_STUDIO_SECURITY_NOT_VERIFIED",
});

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const output = join(ROOT, "docs/release/out/studio-security.json");
const evidenceDirectory = join(ROOT, "docs/release/out/studio-security");

const FRONTEND_SIGNATURES = [
  { name: "react", license: "MIT", pattern: /react\.production\.min\.js|__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED/ },
  { name: "react-dom", license: "MIT", pattern: /react-dom\.production\.min\.js|react-dom\.production/ },
  { name: "scheduler", license: "MIT", pattern: /scheduler\.production/ },
  { name: "lucide-react", license: "ISC", pattern: /lucide/i },
];

function run(command, args, cwd, env) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolveRun({ stdout, stderr, code }));
  });
}

function licenseFor(name) {
  const candidates = [
    join(ROOT, "node_modules", name, "LICENSE"),
    join(ROOT, "apps/studio/node_modules", name, "LICENSE"),
    join(ROOT, "apps/control-plane/node_modules", name, "LICENSE"),
    join(ROOT, "packages/durability-postgres/node_modules", name, "LICENSE"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) return { path: path.slice(ROOT.length + 1), text: readFileSync(path, "utf8").slice(0, 400) };
  }
  return { path: null, text: null };
}

function scanFrontend(studioTarball) {
  const listing = execFileSync("tar", ["-tzf", studioTarball], { encoding: "utf8" }).split("\n").filter(Boolean);
  const jsEntries = listing.filter((name) => name.endsWith(".js") && name.startsWith("package/dist/"));
  const hashes = jsEntries.map((entry) => {
    const bytes = execFileSync("tar", ["-xOf", studioTarball, entry]);
    return { entry, sha256: sha256(bytes), bytes: bytes.length };
  });
  const combined = jsEntries.map((entry) => execFileSync("tar", ["-xOf", studioTarball, entry], { encoding: "utf8" })).join("\n");
  const embedded = FRONTEND_SIGNATURES.map((item) => ({
    name: item.name,
    license: item.license,
    detectedInAssets: item.pattern.test(combined),
    notice: licenseFor(item.name),
  }));
  return { jsEntries: hashes, embedded };
}

export function decideStudioSecurity(report, expected, now = Date.now()) {
  if (report?.schemaVersion !== 1 || report?.suite !== "aao.studio.security" || !expected ||
      report.sourceCommit !== expected.sourceCommit || report.version !== expected.version ||
      report.sdkManifestSha256 !== expected.sdkManifestSha256 || report.studioManifestSha256 !== expected.studioManifestSha256 ||
      !Array.isArray(report.exceptions) || report.exceptions.length !== 0 ||
      !report.consumer || report.consumer.registry !== "https://registry.npmjs.org/" ||
      !/^[a-f0-9]{64}$/.test(report.consumer.auditSha256 ?? "") ||
      !Array.isArray(report.consumer.advisories) ||
      !Number.isFinite(Date.parse(report.consumer.auditedAt)) ||
      now - Date.parse(report.consumer.auditedAt) > 24 * 60 * 60 * 1000 ||
      now - Date.parse(report.consumer.auditedAt) < 0 ||
      report.consumer.reactInstalledAsPackage === true ||
      !Array.isArray(report.frontend?.embedded) ||
      !report.frontend.embedded.some((item) => item.name === "react" && item.detectedInAssets === true) ||
      !report.frontend.embedded.some((item) => item.name === "react-dom" && item.detectedInAssets === true)) {
    return STUDIO_SECURITY_VERDICTS.NOT_VERIFIED;
  }
  if ((report.consumer.advisories?.length ?? 0) > 0) return STUDIO_SECURITY_VERDICTS.BLOCKED;
  return STUDIO_SECURITY_VERDICTS.PASS;
}

export async function runStudioSecurity() {
  const report = {
    schemaVersion: 1,
    suite: "aao.studio.security",
    sourceCommit: null,
    version: SDK_VERSION,
    sdkManifest: "docs/release/out/sdk/manifest.json",
    studioManifest: "docs/release/out/studio/manifest.json",
    sdkManifestSha256: null,
    studioManifestSha256: null,
    startedAt: new Date().toISOString(),
    exceptions: [],
    residualRisk: [],
    verdict: STUDIO_SECURITY_VERDICTS.NOT_VERIFIED,
  };
  const save = () => {
    mkdirSync(evidenceDirectory, { recursive: true });
    writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  };
  save();
  const consumerDir = mkdtempSync(join(tmpdir(), "aao-studio-sec-"));
  try {
    const source = gitSource(ROOT);
    if (!source.worktreeClean) throw new Error("Studio security evidence requires clean source");
    report.sourceCommit = source.sourceCommit;
    const sdkManifestBytes = readFileSync(join(ROOT, "docs/release/out/sdk/manifest.json"));
    const studioManifestBytes = readFileSync(join(ROOT, "docs/release/out/studio/manifest.json"));
    const sdkManifest = JSON.parse(sdkManifestBytes.toString("utf8"));
    const studioManifest = JSON.parse(studioManifestBytes.toString("utf8"));
    if (sdkManifest.sourceCommit !== source.sourceCommit || studioManifest.sourceCommit !== source.sourceCommit) {
      throw new Error("Packed manifests are not bound to the current commit");
    }
    report.sdkManifestSha256 = sha256(sdkManifestBytes);
    report.studioManifestSha256 = sha256(studioManifestBytes);
    report.artifacts = [...sdkManifest.artifacts, ...studioManifest.artifacts].map((item) => ({
      name: item.name,
      file: item.file,
      sha256: item.sha256,
    }));
    const tarballs = [
      ...sdkManifest.artifacts.map((item) => join(ROOT, "docs/release/out/sdk", item.file)),
      ...studioManifest.artifacts.map((item) => join(ROOT, "docs/release/out/studio", item.file)),
    ];
    const studioTar = tarballs.find((file) => file.includes("aao-studio-"));
    writeFileSync(join(consumerDir, "package.json"), JSON.stringify({
      name: "studio-security-consumer",
      private: true,
      type: "module",
      dependencies: { "@aao/framework": SDK_VERSION, "@aao/control-plane": SDK_VERSION, "@aao/studio": SDK_VERSION, "@aao/durability-postgres": SDK_VERSION, "@aao/worker": SDK_VERSION },
    }, null, 2));
    const env = isolatedEnv({
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    });
    const install = await run("npm", ["install", "--ignore-scripts", ...tarballs], consumerDir, env);
    if (install.code !== 0) throw new Error(`Isolated Studio install failed\n${install.stderr}`);
    const audit = await run("npm", ["audit", "--omit=dev", "--json", "--registry=https://registry.npmjs.org/"], consumerDir, env);
    if (![0, 1].includes(audit.code)) throw new Error(`npm audit did not complete\n${audit.stderr}`);
    const auditReport = JSON.parse(audit.stdout);
    // The audit says nothing about a package that did not get installed.
    for (const name of ["pg", "jose", "openid-client", "@aao/durability-postgres", "@aao/worker"]) if (!existsSync(join(consumerDir, "node_modules", name, "package.json"))) throw new Error(`${name} is missing from the audited install`);
    const auditBytes = `${JSON.stringify(auditReport, null, 2)}\n`;
    writeFileSync(join(evidenceDirectory, "npm.json"), auditBytes);
    const lock = existsSync(join(consumerDir, "package-lock.json")) ? JSON.parse(readFileSync(join(consumerDir, "package-lock.json"), "utf8")) : { packages: {} };
    const installed = Object.entries(lock.packages ?? {})
      .filter(([path, item]) => path.startsWith("node_modules/") && item?.version)
      .map(([path, item]) => ({ name: path.slice(path.lastIndexOf("node_modules/") + 13), version: item.version }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const reactInstalledAsPackage = installed.some((item) => item.name === "react" || item.name === "react-dom");
    report.consumer = {
      packageManager: "npm",
      auditedAt: new Date().toISOString(),
      registry: "https://registry.npmjs.org/",
      auditCommand: "npm audit --omit=dev --json",
      auditExitCode: audit.code,
      auditCounts: auditReport.metadata?.vulnerabilities ?? {},
      auditSha256: sha256(auditBytes),
      advisories: uniqueAdvisories("npm", auditReport),
      runtimeClosure: installed,
      reactInstalledAsPackage,
    };
    report.controlPlane = {
      productionPackages: installed.filter((item) => item.name === "fastify" || item.name.startsWith("@fastify/") || item.name === "zod" || ["pg", "jose", "openid-client", "oauth4webapi"].includes(item.name) || item.name.startsWith("pg-") || item.name.startsWith("@aao/")),
      notices: ["fastify", "zod", "pg", "jose", "openid-client"].map((name) => ({ name, license: "MIT", notice: licenseFor(name) })),
    };
    report.frontend = {
      declaredBuildDependencies: ["react", "react-dom", "lucide-react"],
      ...scanFrontend(studioTar),
      limitation: "Embedded frontend inventory is a packed-asset signature scan plus declared Studio build dependencies. It is not a general-purpose SBOM platform.",
    };
    report.residualRisk = [
      ...new Set(report.consumer.advisories.map((item) => item.id)),
      ...(report.frontend.embedded.filter((item) => item.name === "lucide-react" && !item.detectedInAssets).map(() => "lucide-react-tree-shaken")),
    ];
    if (gitSource(ROOT).sourceCommit !== source.sourceCommit || !gitSource(ROOT).worktreeClean) {
      throw new Error("Source changed during Studio security audit");
    }
    report.verdict = decideStudioSecurity(report, {
      sourceCommit: source.sourceCommit,
      version: SDK_VERSION,
      sdkManifestSha256: report.sdkManifestSha256,
      studioManifestSha256: report.studioManifestSha256,
    });
    report.finishedAt = new Date().toISOString();
    save();
  } catch (error) {
    report.verdict = STUDIO_SECURITY_VERDICTS.NOT_VERIFIED;
    report.failure = error instanceof Error ? error.message.slice(0, 800) : "Studio security audit failed";
    report.finishedAt = new Date().toISOString();
    save();
  } finally {
    rmSync(consumerDir, { recursive: true, force: true });
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = await runStudioSecurity();
  process.stdout.write(`${JSON.stringify({
    verdict: report.verdict,
    sourceCommit: report.sourceCommit,
    version: report.version,
    advisories: report.consumer?.advisories?.length ?? null,
    reactInstalledAsPackage: report.consumer?.reactInstalledAsPackage ?? null,
    frontend: report.frontend?.embedded?.map((item) => ({ name: item.name, detectedInAssets: item.detectedInAssets })),
    failure: report.failure,
  }, null, 2)}\n`);
  process.exitCode = report.verdict === STUDIO_SECURITY_VERDICTS.PASS ? 0 : 1;
}
