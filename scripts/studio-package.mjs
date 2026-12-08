import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { inspectTarball, PACK_SCAN_LIMITATION } from "./pack-inventory.mjs";
import { ROOT, SDK_VERSION, distributionGraph, releaseDependencies, releaseExports, verifyImports } from "./sdk-package.mjs";

export const STUDIO_PACK_VERSION = SDK_VERSION;
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

function walk(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symlink in build output: ${path}`);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function packOne({ name, stage, extraAllowed, output }) {
  const packOutput = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", output, "--silent"], { cwd: stage, encoding: "utf8" }).trim();
  const file = basename(packOutput.split("\n").at(-1));
  const archive = inspectTarball(join(output, file), {
    publishable: true,
    extraAllowed,
    limits: { maxEntries: 800, maxEntryBytes: 2_097_152, maxScanBytes: 16_777_216 },
  });
  if (archive.findings.length) throw new Error(`Unsafe Studio archive ${name}: ${JSON.stringify(archive.findings)}`);
  if (archive.packedName !== name || archive.packedVersion !== STUDIO_PACK_VERSION) throw new Error(`Packed metadata mismatch: ${name}`);
  return { name, version: STUDIO_PACK_VERSION, file, sha256: sha256(readFileSync(join(output, file))) };
}

export function buildStudioArtifacts(options = {}) {
  const root = options.root ?? ROOT;
  const output = options.output ?? join(root, "docs/release/out/studio");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain=v1"], { cwd: root, encoding: "utf8" }).trim() !== "";
  if (dirty && !options.allowDirty) throw new Error("Dirty source cannot produce a qualified Studio candidate");
  const studioDist = join(root, "apps/studio/dist");
  const controlDist = join(root, "apps/control-plane/dist");
  if (!existsSync(join(studioDist, "index.html"))) throw new Error("Missing Studio frontend build (pnpm --filter @aao/studio build)");
  if (!existsSync(join(controlDist, "studio/start.js"))) throw new Error("Missing control-plane Studio entry (pnpm --filter @aao/control-plane build)");
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const staging = mkdtempSync(join(tmpdir(), "aao-studio-stage-"));
  const graph = distributionGraph(root);
  const selected = new Set([...graph.order, "@aao/control-plane"]);
  try {
    const studioStage = join(staging, "studio");
    mkdirSync(studioStage, { recursive: true });
    cpSync(studioDist, join(studioStage, "dist"), { recursive: true });
    cpSync(join(root, "apps/studio/README.md"), join(studioStage, "README.md"));
    cpSync(join(root, "LICENSE"), join(studioStage, "LICENSE"));
    const studioManifest = {
      name: "@aao/studio",
      version: STUDIO_PACK_VERSION,
      description: "Optional compiled AAO Studio frontend assets. Not part of the Framework SDK closure.",
      license: "MIT",
      type: "module",
      engines: { node: ">=22.23.4 <23.0.0" },
      files: ["dist", "README.md", "LICENSE"],
      exports: { "./package.json": "./package.json" },
    };
    writeJson(join(studioStage, "package.json"), studioManifest);
    const studioFiles = walk(join(studioStage, "dist")).map((file) => `package/${relative(studioStage, file)}`);
    const studioArtifact = packOne({
      name: "@aao/studio",
      stage: studioStage,
      extraAllowed: studioFiles,
      output,
    });

    const controlStage = join(staging, "control-plane");
    mkdirSync(join(controlStage, "dist"), { recursive: true });
    for (const file of walk(controlDist)) {
      if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;
      const target = join(controlStage, "dist", relative(controlDist, file));
      mkdirSync(dirname(target), { recursive: true });
      cpSync(file, target);
    }
    cpSync(join(root, "apps/control-plane/README.md"), join(controlStage, "README.md"));
    cpSync(join(root, "LICENSE"), join(controlStage, "LICENSE"));
    const source = JSON.parse(readFileSync(join(root, "apps/control-plane/package.json"), "utf8"));
    const release = {
      name: "@aao/control-plane",
      version: STUDIO_PACK_VERSION,
      description: source.description ?? "Optional AAO Studio control plane.",
      license: "MIT",
      type: "module",
      engines: source.engines ?? { node: ">=22.23.4 <23.0.0" },
      main: "./dist/studio/start.js",
      types: "./dist/studio/start.d.ts",
      files: ["dist/**/*.js", "dist/**/*.d.ts", "README.md", "LICENSE"],
      dependencies: releaseDependencies(source.dependencies, selected),
      optionalDependencies: { "@aao/studio": STUDIO_PACK_VERSION },
      exports: source.exports,
    };
    writeJson(join(controlStage, "package.json"), release);
    release.exports = releaseExports(source, controlStage);
    writeJson(join(controlStage, "package.json"), release);
    verifyImports(controlStage, release, selected);
    const controlArtifact = packOne({
      name: "@aao/control-plane",
      stage: controlStage,
      extraAllowed: [],
      output,
    });
    const manifest = {
      schemaVersion: 1,
      suite: "aao.studio.distribution",
      version: STUDIO_PACK_VERSION,
      sourceCommit,
      branch: execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim(),
      worktreeClean: !dirty,
      artifacts: [studioArtifact, controlArtifact],
      limitations: [
        PACK_SCAN_LIMITATION,
        "Studio is optional. React is bundled into compiled assets and is not a Framework SDK dependency.",
        "npm scope ownership and public publication are unverified.",
      ],
    };
    writeJson(join(output, "manifest.json"), manifest);
    return { manifest, output };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = buildStudioArtifacts({ allowDirty: process.argv.includes("--allow-dirty") });
    process.stdout.write(`STUDIO_PACKAGES_BUILT ${result.manifest.artifacts.length} ${result.output}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
