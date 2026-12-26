import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { TextDecoder } from "node:util";
import { inspectTarball } from "./pack-inventory.mjs";
import { ROOT, SDK_VERSION, verifyArtifactHashes } from "./sdk-package.mjs";

export const PUBLIC_SCOPE = "@applied-ai-operations/";
const SOURCE_SCOPE = "@aao/";
/** Packed and audited with Studio, but not part of the public set. Publishing them is a separate decision (Sprint 43 handoff). */
const NOT_PUBLIC = new Set(["@aao/durability-postgres", "@aao/worker"]);
const OUTPUT = join(ROOT, "docs/release/out/public-npm");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const decoder = new TextDecoder("utf-8", { fatal: true });

function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Unexpected symlink in staged package: ${path}`);
    return entry.isDirectory() ? files(path) : [path];
  });
}

/** A README that says something else than expected stops the build, so no package can name another version. */
function rewriteReadme(path, from, to) {
  const readme = readFileSync(path, "utf8");
  if (readme.split(from).length !== 2) throw new Error(`Expected this text once in ${path}: ${from}`);
  writeFileSync(path, readme.replace(from, to));
}

function rewritePackage(stage) {
  for (const path of files(stage)) {
    const bytes = readFileSync(path);
    if (!bytes.includes(SOURCE_SCOPE)) continue;
    let value;
    try { value = decoder.decode(bytes); }
    catch { throw new Error(`Cannot rewrite binary package file: ${path}`); }
    writeFileSync(path, value.replaceAll(SOURCE_SCOPE, PUBLIC_SCOPE));
  }
  const manifest = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
  if (!manifest.name.startsWith(PUBLIC_SCOPE) || manifest.version !== SDK_VERSION || manifest.private === true) {
    throw new Error(`Invalid public package metadata: ${manifest.name}`);
  }
  for (const dependencies of [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
    for (const [name, spec] of Object.entries(dependencies ?? {})) {
      if (name.startsWith(SOURCE_SCOPE) || spec.startsWith("workspace:") || spec.startsWith("file:")) {
        throw new Error(`Unresolved public dependency: ${manifest.name} -> ${name}`);
      }
    }
  }
  const readmePath = join(stage, "README.md");
  if (manifest.name === `${PUBLIC_SCOPE}framework`) {
    rewriteReadme(readmePath,
      "Status: local monorepo package, not published.",
      `Version ${SDK_VERSION}. Install with \`npm install ${PUBLIC_SCOPE}framework@${SDK_VERSION}\`.`,
    );
  }
  if (manifest.name === `${PUBLIC_SCOPE}studio`) {
    rewriteReadme(readmePath,
      `# after packing\nnpm install ./aao-studio-${SDK_VERSION}.tgz ./aao-control-plane-${SDK_VERSION}.tgz`,
      `# after publication\nnpm install ${PUBLIC_SCOPE}framework@${SDK_VERSION} ${PUBLIC_SCOPE}control-plane@${SDK_VERSION} ${PUBLIC_SCOPE}studio@${SDK_VERSION}`,
    );
  }
  return manifest;
}

export function buildPublicNpmArtifacts({ allowDirty = false } = {}) {
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  const worktreeClean = execFileSync("git", ["status", "--porcelain=v1"], { cwd: ROOT, encoding: "utf8" }).trim() === "";
  if (!worktreeClean && !allowDirty) throw new Error("Dirty source cannot produce a qualified public npm candidate");
  const sources = ["sdk", "studio"].map((kind) => {
    const directory = join(ROOT, "docs/release/out", kind);
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
    if (manifest.sourceCommit !== sourceCommit || manifest.version !== SDK_VERSION || !manifest.worktreeClean) {
      throw new Error(`Stale ${kind} artifacts`);
    }
    verifyArtifactHashes(manifest, directory);
    return { kind, directory, manifest };
  });
  rmSync(OUTPUT, { recursive: true, force: true });
  mkdirSync(OUTPUT, { recursive: true });
  const artifacts = [];
  for (const { kind, directory, manifest } of sources) {
    for (const item of manifest.artifacts) {
      if (!item.name.startsWith(SOURCE_SCOPE)) throw new Error(`Unexpected source package: ${item.name}`);
      if (NOT_PUBLIC.has(item.name)) continue;
      const source = join(directory, item.file);
      const sourceEntries = execFileSync("tar", ["-tzf", source], { encoding: "utf8" }).split("\n").filter(Boolean);
      const original = inspectTarball(source, { publishable: true,
        extraAllowed: kind === "studio" ? sourceEntries.filter((name) => name.startsWith("package/dist/")) : ["package/conformance/server.mjs"],
        limits: kind === "studio" ? { maxEntries: 800, maxEntryBytes: 2_097_152, maxScanBytes: 16_777_216 } : {},
      });
      if (original.findings.length) throw new Error(`Unsafe source artifact: ${item.name}`);
      const temporary = mkdtempSync(join(tmpdir(), "aao-public-stage-"));
      try {
        execFileSync("tar", ["-xzf", source, "-C", temporary]);
        const stage = join(temporary, "package");
        const publicManifest = rewritePackage(stage);
        if (publicManifest.name !== item.name.replace(SOURCE_SCOPE, PUBLIC_SCOPE)) {
          throw new Error(`Wrong mapped name: ${publicManifest.name}`);
        }
        const file = basename(execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", OUTPUT, "--silent"],
          { cwd: stage, encoding: "utf8" }).trim().split("\n").at(-1));
        const published = join(OUTPUT, file);
        const final = inspectTarball(published, { publishable: true,
          extraAllowed: original.files.filter((name) => name.startsWith("package/dist/") || name.startsWith("package/conformance/")),
          limits: kind === "studio" ? { maxEntries: 800, maxEntryBytes: 2_097_152, maxScanBytes: 16_777_216 } : {},
        });
        if (final.findings.length || JSON.stringify([...final.files].sort()) !== JSON.stringify([...original.files].sort())) {
          throw new Error(`Unsafe or changed public archive layout: ${publicManifest.name}`);
        }
        artifacts.push({ kind, name: publicManifest.name, version: SDK_VERSION, file,
          sha256: sha256(readFileSync(published)), sourceName: item.name, sourceSha256: item.sha256 });
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  }
  const result = { schemaVersion: 1, suite: "aao.public-npm.distribution", sourceCommit,
    worktreeClean, scope: PUBLIC_SCOPE.slice(0, -1), version: SDK_VERSION, artifacts };
  writeFileSync(join(OUTPUT, "manifest.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = buildPublicNpmArtifacts({ allowDirty: process.argv.includes("--allow-dirty") });
    process.stdout.write(`AAO_PUBLIC_NPM_ARTIFACTS_BUILT ${result.artifacts.length} ${result.sourceCommit}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
