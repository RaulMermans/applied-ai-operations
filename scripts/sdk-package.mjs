import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { inspectTarball, PACK_SCAN_LIMITATION } from "./pack-inventory.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const SDK_VERSION = "1.0.0-rc.1";
/** The npm tag follows from the version, so a prerelease can never be published as `latest`. */
export const npmTag = (version) => version.includes("-") ? /-([a-z]+)\.\d+$/.exec(version)[1] : "latest";
/** npm compares this with the GitHub repository when a workflow publishes without a token. The spelling must match exactly. */
export const packageRepository = (directory) => ({ type: "git", url: "git+https://github.com/RaulMermans/applied-ai-operations.git", directory });
export const SDK_PACKAGES = ["@aao/framework"];
export const EXTRA_ASSETS = { "@aao/mcp-connector": ["conformance/server.mjs"] };
const LOCAL_SPEC = /^(?:workspace:|link:|file:|\/)/;

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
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

export function workspacePackages(root = ROOT) {
  const result = new Map();
  for (const directory of ["packages", "apps", "examples", "benchmarks"]) {
    const base = join(root, directory);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      const path = join(base, entry, "package.json");
      if (!existsSync(path)) continue;
      const manifest = readJson(path);
      if (result.has(manifest.name)) throw new Error(`Duplicate workspace package: ${manifest.name}`);
      result.set(manifest.name, { directory: dirname(path), manifest });
    }
  }
  return result;
}

export function distributionGraph(root = ROOT) {
  const all = workspacePackages(root);
  const selected = new Set();
  const visiting = new Set();
  const order = [];
  const visit = (name) => {
    if (visiting.has(name)) throw new Error(`Circular package dependency: ${[...visiting, name].join(" -> ")}`);
    if (selected.has(name)) return;
    const pkg = all.get(name);
    if (!pkg) throw new Error(`Missing workspace package: ${name}`);
    visiting.add(name);
    for (const [dependency, spec] of Object.entries(pkg.manifest.dependencies ?? {})) {
      if (dependency.startsWith("@aao/")) {
        if (!all.has(dependency)) throw new Error(`Missing transitive dependency: ${name} -> ${dependency}`);
        if (!spec.startsWith("workspace:")) throw new Error(`Unexpected internal dependency spec: ${name} -> ${dependency} ${spec}`);
        visit(dependency);
      }
    }
    visiting.delete(name);
    selected.add(name);
    order.push(name);
  };
  for (const name of SDK_PACKAGES) visit(name);
  return { all, order, edges: order.flatMap((name) =>
    Object.keys(all.get(name).manifest.dependencies ?? {}).filter((dep) => selected.has(dep)).map((dep) => [name, dep])) };
}

export function releaseDependencies(dependencies = {}, selected) {
  const result = {};
  for (const [name, spec] of Object.entries(dependencies)) {
    if (typeof spec !== "string") throw new Error(`Invalid dependency spec: ${name}`);
    if (selected.has(name)) result[name] = SDK_VERSION;
    else if (LOCAL_SPEC.test(spec)) throw new Error(`Unresolved local dependency: ${name} ${spec}`);
    else result[name] = spec;
  }
  return result;
}

export function releaseExports(source, stage) {
  const convert = (value) => {
    if (typeof value === "string") {
      const compiled = value.replace(/^\.\/src\//, "./dist/");
      const adjusted = compiled.endsWith(".d.ts") ? compiled : compiled.replace(/\.ts$/, ".d.ts");
      if (!adjusted.startsWith("./") || adjusted.includes("..")) throw new Error(`Unsafe export: ${value}`);
      if (!existsSync(join(stage, adjusted))) throw new Error(`Broken export: ${adjusted}`);
      return adjusted;
    }
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(item)]));
    throw new Error("Invalid export map");
  };
  const exports = source.exports ?? { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } };
  return convert(exports);
}

export function verifyImports(stage, manifest, selected) {
  const runtimeFiles = [
    ...walk(join(stage, "dist")).filter((path) => path.endsWith(".js")),
    ...(EXTRA_ASSETS[manifest.name] ?? []).map((asset) => join(stage, asset)),
  ];
  for (const file of runtimeFiles) {
    const source = readFileSync(file, "utf8");
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS);
    const specs = [];
    const visit = (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text);
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text);
      if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(sourceFile) === "require")) specs.push(node.arguments[0].text);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    for (const spec of specs) {
      if (spec.startsWith(".") || spec.startsWith("node:")) continue;
      const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      if (!manifest.dependencies[name] && !manifest.optionalDependencies?.[name] && !manifest.peerDependencies?.[name]) {
        throw new Error(`Undeclared runtime dependency in ${manifest.name}: ${name} (${relative(stage, file)})`);
      }
      if (name.startsWith("@aao/") && !selected.has(name)) throw new Error(`Unpacked internal import: ${name}`);
    }
  }
}

export function assertPackageEntrypoints(stage, manifest) {
  if (!existsSync(join(stage, manifest.main)) || !existsSync(join(stage, manifest.types))) {
    throw new Error(`Missing main or declaration: ${manifest.name}`);
  }
  for (const path of Object.values(manifest.bin ?? {})) {
    if (!existsSync(join(stage, path))) throw new Error(`Missing CLI executable: ${path}`);
  }
}

export function assertSdkManifest(manifest, selected) {
  if (!manifest || typeof manifest !== "object" || manifest.schemaVersion !== 1 || manifest.suite !== "aao.sdk.distribution" ||
      manifest.version !== SDK_VERSION || !/^[0-9a-f]{40}$/.test(manifest.sourceCommit) ||
      typeof manifest.branch !== "string" || typeof manifest.worktreeClean !== "boolean" ||
      !Array.isArray(manifest.packageOrder) || manifest.packageOrder.length !== selected.size ||
      new Set(manifest.packageOrder).size !== selected.size || manifest.packageOrder.some((name) => !selected.has(name)) ||
      !Array.isArray(manifest.edges) || manifest.edges.some((edge) => !Array.isArray(edge) || edge.length !== 2 || edge.some((name) => !selected.has(name))) ||
      !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== selected.size) throw new Error("Invalid SDK release manifest");
  const names = new Set();
  for (const item of manifest.artifacts) {
    if (!selected.has(item.name) || names.has(item.name) || item.version !== SDK_VERSION ||
        !/^[0-9a-f]{64}$/.test(item.sha256) || !/^[a-z0-9._-]+\.tgz$/.test(item.file) ||
        !item.dependencies || typeof item.dependencies !== "object" || !item.exports || typeof item.exports !== "object" ||
        Object.entries(item.dependencies).some(([name, spec]) => selected.has(name) ? spec !== SDK_VERSION : typeof spec !== "string" || LOCAL_SPEC.test(spec))) {
      throw new Error("Invalid SDK artifact record");
    }
    names.add(item.name);
  }
  return manifest;
}

export function verifyArtifactHashes(manifest, directory) {
  for (const item of manifest.artifacts) {
    if (sha256(readFileSync(join(directory, item.file))) !== item.sha256) throw new Error(`Artifact hash mismatch: ${item.name}`);
  }
}

export function buildSdkArtifacts(options = {}) {
  const root = options.root ?? ROOT;
  const output = options.output ?? join(root, "docs/release/out/sdk");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain=v1"], { cwd: root, encoding: "utf8" }).trim() !== "";
  if (dirty && !options.allowDirty) throw new Error("Dirty source cannot produce a qualified SDK candidate");
  const graph = distributionGraph(root);
  const selected = new Set(graph.order);
  const staging = mkdtempSync(join(tmpdir(), "aao-sdk-stage-"));
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const artifacts = [];
  try {
    for (const name of graph.order) {
      const { directory, manifest: source } = graph.all.get(name);
      const stage = join(staging, name.replace("/", "__"));
      mkdirSync(stage, { recursive: true });
      const dist = join(directory, "dist");
      if (!existsSync(dist)) throw new Error(`Missing build output: ${name}`);
      for (const file of walk(dist)) {
        if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;
        const target = join(stage, "dist", relative(dist, file));
        mkdirSync(dirname(target), { recursive: true });
        cpSync(file, target);
      }
      if (existsSync(join(directory, "README.md"))) cpSync(join(directory, "README.md"), join(stage, "README.md"));
      else writeFileSync(join(stage, "README.md"), `# ${name}\n\nInternal AAO runtime dependency distributed with @aao/framework. The supported developer API is @aao/framework.\n`);
      cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));
      for (const asset of EXTRA_ASSETS[name] ?? []) {
        const sourceAsset = join(directory, asset);
        if (!existsSync(sourceAsset)) throw new Error(`Missing runtime asset: ${name} ${asset}`);
        mkdirSync(dirname(join(stage, asset)), { recursive: true });
        cpSync(sourceAsset, join(stage, asset));
      }
      const release = {
        name, version: SDK_VERSION, description: source.description ?? `AAO internal dependency ${name}`,
        license: "MIT", repository: packageRepository(relative(root, directory)), type: "module", engines: source.engines ?? { node: ">=22.23.4 <23.0.0" },
        main: "./dist/index.js", types: "./dist/index.d.ts",
        files: ["dist/**/*.js", "dist/**/*.d.ts", "README.md", "LICENSE", ...(EXTRA_ASSETS[name] ?? [])],
        dependencies: releaseDependencies(source.dependencies, selected),
        ...source.optionalDependencies ? { optionalDependencies: releaseDependencies(source.optionalDependencies, selected) } : {},
        ...source.peerDependencies ? { peerDependencies: releaseDependencies(source.peerDependencies, selected) } : {},
        ...source.peerDependenciesMeta ? { peerDependenciesMeta: source.peerDependenciesMeta } : {},
        ...source.bin ? { bin: source.bin } : {},
      };
      writeJson(join(stage, "package.json"), release);
      release.exports = releaseExports(source, stage);
      assertPackageEntrypoints(stage, release);
      verifyImports(stage, release, selected);
      writeJson(join(stage, "package.json"), release);
      const packOutput = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", output, "--silent"], { cwd: stage, encoding: "utf8" }).trim();
      const file = basename(packOutput.split("\n").at(-1));
      const archive = inspectTarball(join(output, file), {
        publishable: true,
        extraAllowed: (EXTRA_ASSETS[name] ?? []).map((asset) => `package/${asset}`),
      });
      if (archive.findings.length) throw new Error(`Unsafe SDK archive ${name}: ${JSON.stringify(archive.findings)}`);
      if (archive.packedName !== name || archive.packedVersion !== SDK_VERSION) throw new Error(`Packed metadata mismatch: ${name}`);
      artifacts.push({ name, version: SDK_VERSION, file, sha256: sha256(readFileSync(join(output, file))), dependencies: release.dependencies, exports: release.exports, bin: release.bin ?? {} });
    }
    const manifest = {
      schemaVersion: 1, suite: "aao.sdk.distribution", version: SDK_VERSION, sourceCommit,
      branch: execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim(),
      worktreeClean: !dirty, packageOrder: graph.order, edges: graph.edges, artifacts,
      limitations: [PACK_SCAN_LIMITATION, "npm scope ownership and public publication are unverified."],
    };
    assertSdkManifest(manifest, selected);
    verifyArtifactHashes(manifest, output);
    writeJson(join(output, "manifest.json"), manifest);
    return { manifest, output };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = buildSdkArtifacts({ allowDirty: process.argv.includes("--allow-dirty") });
    process.stdout.write(`SDK_PACKAGES_BUILT ${result.manifest.artifacts.length} ${result.output}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
