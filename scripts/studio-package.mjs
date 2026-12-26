import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { inspectTarball, PACK_SCAN_LIMITATION } from "./pack-inventory.mjs";
import { ROOT, SDK_VERSION, distributionGraph, packageRepository, releaseDependencies, releaseExports, verifyImports } from "./sdk-package.mjs";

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
  if (!existsSync(join(studioDist, "index.html"))) throw new Error("Missing Studio frontend build (pnpm --filter @aao/studio build)");
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const staging = mkdtempSync(join(tmpdir(), "aao-studio-stage-"));
  const graph = distributionGraph(root);
  const selected = new Set([...graph.order, "@aao/control-plane", "@aao/durability-postgres", "@aao/worker"]);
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
      repository: packageRepository("apps/studio"),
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

    // The shared backend and the worker are optional too (ADR-051), so they ship beside Studio and never in the SDK closure.
    const packNode = ({ name, directory, entry, extraFiles = [], overrides = {} }) => {
      const stage = join(staging, name.slice("@aao/".length));
      const dist = join(root, directory, "dist");
      if (!existsSync(join(dist, entry))) throw new Error(`Missing ${name} build (pnpm --filter ${name} build)`);
      for (const file of walk(dist)) {
        if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;
        const target = join(stage, "dist", relative(dist, file));
        mkdirSync(dirname(target), { recursive: true });
        cpSync(file, target);
      }
      for (const file of extraFiles) cpSync(join(root, directory, file), join(stage, file), { recursive: true });
      cpSync(join(root, directory, "README.md"), join(stage, "README.md"));
      cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));
      const source = JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"));
      const release = {
        name,
        version: STUDIO_PACK_VERSION,
        description: source.description ?? "Optional AAO Studio control plane.",
        license: "MIT",
        repository: packageRepository(directory),
        type: "module",
        engines: source.engines ?? { node: ">=22.23.4 <23.0.0" },
        ...(source.bin ? { bin: source.bin } : {}),
        files: ["dist/**/*.js", "dist/**/*.d.ts", ...extraFiles.map((file) => `${file}/*`), "README.md", "LICENSE"],
        dependencies: releaseDependencies(source.dependencies, selected),
        exports: source.exports,
        ...overrides,
      };
      writeJson(join(stage, "package.json"), release);
      release.exports = releaseExports(source, stage);
      writeJson(join(stage, "package.json"), release);
      verifyImports(stage, release, selected);
      return packOne({ name, stage, extraAllowed: extraFiles.flatMap((file) => walk(join(stage, file)).map((path) => `package/${relative(stage, path)}`)), output });
    };
    // Only hosted sign-in uses the Postgres backend (ADR-052), so a local install is not asked to have it.
    const hostedOnly = "@aao/durability-postgres";
    const controlDependencies = releaseDependencies(JSON.parse(readFileSync(join(root, "apps/control-plane/package.json"), "utf8")).dependencies, selected);
    delete controlDependencies[hostedOnly];
    const controlArtifact = packNode({
      name: "@aao/control-plane", directory: "apps/control-plane", entry: "studio/start.js",
      overrides: { main: "./dist/studio/start.js", types: "./dist/studio/start.d.ts", optionalDependencies: { "@aao/studio": STUDIO_PACK_VERSION },
        dependencies: controlDependencies, peerDependencies: { [hostedOnly]: STUDIO_PACK_VERSION }, peerDependenciesMeta: { [hostedOnly]: { optional: true } } },
    });
    const postgresArtifact = packNode({
      name: "@aao/durability-postgres", directory: "packages/durability-postgres", entry: "index.js", extraFiles: ["migrations"],
      overrides: { main: "./dist/index.js", types: "./dist/index.d.ts" },
    });
    const workerArtifact = packNode({ name: "@aao/worker", directory: "apps/worker", entry: "main.js" });
    const manifest = {
      schemaVersion: 1,
      suite: "aao.studio.distribution",
      version: STUDIO_PACK_VERSION,
      sourceCommit,
      branch: execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim(),
      worktreeClean: !dirty,
      artifacts: [studioArtifact, controlArtifact, postgresArtifact, workerArtifact],
      limitations: [
        PACK_SCAN_LIMITATION,
        "Studio is optional. React is bundled into compiled assets and is not a Framework SDK dependency.",
        "The Postgres backend and the worker are optional. Local use needs neither. Hosted sign-in needs both.",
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
