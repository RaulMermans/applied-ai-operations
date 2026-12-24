import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SDK_VERSION, assertPackageEntrypoints, assertSdkManifest, distributionGraph, releaseDependencies, releaseExports, verifyArtifactHashes, verifyImports } from "../../../scripts/sdk-package.mjs";
import { isolatedEnv } from "../../../scripts/child-env.mjs";
import { DECISIONS, REPORT_SUITE, assertReportIdentity } from "../../../scripts/release-verify-sdk.mjs";

const directories: string[] = [];
function temp() {
  const directory = mkdtempSync(join(tmpdir(), "aao-sdk-test-"));
  directories.push(directory);
  return directory;
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const sourceCommit = "a".repeat(40);
const artifact = (bytes: string) => ({
  name: "@aao/framework", version: SDK_VERSION, file: "framework.tgz",
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

describe("SDK distribution contract", () => {
  it("rejects a missing transitive workspace dependency", () => {
    const root = temp();
    mkdirSync(join(root, "packages/framework"), { recursive: true });
    writeFileSync(join(root, "packages/framework/package.json"), JSON.stringify({
      name: "@aao/framework", dependencies: { "@aao/missing": "workspace:*" },
    }));
    expect(() => distributionGraph(root)).toThrow(/Missing transitive dependency/);
  });

  it("rejects malformed and incomplete release manifests", () => {
    const selected = new Set(["@aao/framework"]);
    const base = { schemaVersion: 1, suite: "aao.sdk.distribution", version: SDK_VERSION, sourceCommit, branch: "test", worktreeClean: true, packageOrder: ["@aao/framework"], edges: [] };
    expect(() => assertSdkManifest({}, selected)).toThrow(/Invalid SDK release manifest/);
    expect(() => assertSdkManifest({ ...base, artifacts: [] }, selected)).toThrow(/Invalid SDK release manifest/);
    expect(() => assertSdkManifest({ ...base, artifacts: [{ ...artifact("ok"), file: "../escape.tgz", dependencies: {}, exports: {} }] }, selected)).toThrow(/Invalid SDK artifact record/);
    expect(() => assertSdkManifest({ ...base, artifacts: [{ ...artifact("ok"), version: "0.0.0", dependencies: {}, exports: {} }] }, selected)).toThrow(/Invalid SDK artifact record/);
  });

  it("rewrites only the selected package closure and rejects monorepo-only specs", () => {
    const selected = new Set(["@aao/contracts"]);
    expect(releaseDependencies({ "@aao/contracts": "workspace:*", zod: "^4.6.7" }, selected)).toEqual({ "@aao/contracts": SDK_VERSION, zod: "^4.6.7" });
    expect(() => releaseDependencies({ "@aao/missing": "workspace:*" }, selected)).toThrow(/Unresolved local dependency/);
    expect(() => releaseDependencies({ outside: "link:../outside" }, selected)).toThrow(/Unresolved local dependency/);
  });

  it("rejects broken exports, missing declarations and missing CLI files", () => {
    const stage = temp();
    mkdirSync(join(stage, "dist"), { recursive: true });
    writeFileSync(join(stage, "dist/index.js"), "");
    expect(() => releaseExports({ exports: { ".": { types: "./dist/missing.d.ts", default: "./dist/index.js" } } }, stage)).toThrow(/Broken export/);
    expect(() => assertPackageEntrypoints(stage, { name: "@aao/framework", main: "./dist/index.js", types: "./dist/index.d.ts" })).toThrow(/Missing main or declaration/);
    writeFileSync(join(stage, "dist/index.d.ts"), "");
    expect(() => assertPackageEntrypoints(stage, { name: "@aao/framework", main: "./dist/index.js", types: "./dist/index.d.ts", bin: { aao: "./dist/cli.js" } })).toThrow(/Missing CLI executable/);
  });

  it("rejects undeclared runtime imports from staged JavaScript", () => {
    const stage = temp();
    mkdirSync(join(stage, "dist"), { recursive: true });
    writeFileSync(join(stage, "dist/index.js"), 'import "left-pad";\n');
    expect(() => verifyImports(stage, { name: "@aao/example", dependencies: {} }, new Set())).toThrow(/Undeclared runtime dependency/);
  });

  it("rejects changed package bytes after manifest creation", () => {
    const directory = temp();
    writeFileSync(join(directory, "framework.tgz"), "original");
    const manifest = { schemaVersion: 1, version: SDK_VERSION, sourceCommit, artifacts: [artifact("original")] };
    expect(() => verifyArtifactHashes(manifest, directory)).not.toThrow();
    writeFileSync(join(directory, "framework.tgz"), "tampered");
    expect(() => verifyArtifactHashes(manifest, directory)).toThrow(/Artifact hash mismatch/);
  });

  it("rejects stale or failed release-ready reports", () => {
    const source = { sourceCommit, worktreeClean: true };
    const ids = ["git.preflight", "environment.pnpm", "environment.npm", "local-v1.release", "local-v1.report", "sdk.package", "sdk.manifest", "sdk.consumer.npm", "sdk.consumer.pnpm", "sdk.docs", "git.postflight"];
    const ready = { suite: REPORT_SUITE, schemaVersion: 1, decision: DECISIONS.READY, sourceCommit, worktreeClean: true, steps: ids.map((id) => ({ id, passed: true })) };
    expect(() => assertReportIdentity(ready, source)).not.toThrow();
    expect(() => assertReportIdentity({ ...ready, sourceCommit: "b".repeat(40) }, source)).toThrow(/Stale or invalid/);
    expect(() => assertReportIdentity({ ...ready, steps: ready.steps.map((step) => step.id === "sdk.consumer.npm" ? { ...step, passed: false } : step) }, source)).toThrow(/Stale or invalid/);
    expect(() => assertReportIdentity({ ...ready, steps: ready.steps.filter((step) => step.id !== "sdk.consumer.pnpm") }, source)).toThrow(/Stale or invalid/);
    expect(() => assertReportIdentity({ ...ready, decision: DECISIONS.BLOCKED }, source)).toThrow(/Stale or invalid/);
  });
});

describe("isolated consumer environment", () => {
  const parent = { PATH: "/bin", HOME: "/home/x", NPM_TOKEN: "secret", NODE_PATH: "/repo/node_modules", NODE_TLS_REJECT_UNAUTHORIZED: "0" };

  it("passes the extra CA bundle only when the parent has one", () => {
    expect(isolatedEnv({}, { ...parent, NODE_EXTRA_CA_CERTS: "/ca.pem" }).NODE_EXTRA_CA_CERTS).toBe("/ca.pem");
    for (const value of [undefined, ""]) expect("NODE_EXTRA_CA_CERTS" in isolatedEnv({}, { ...parent, NODE_EXTRA_CA_CERTS: value })).toBe(false);
  });

  it("inherits nothing else, and never a relaxed TLS setting", () => {
    expect(isolatedEnv({ CI: "true" }, parent)).toEqual({ PATH: "/bin", HOME: "/home/x", TMPDIR: "/tmp", CI: "true" });
  });
});
