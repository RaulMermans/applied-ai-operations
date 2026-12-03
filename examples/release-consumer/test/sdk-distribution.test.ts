import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SDK_VERSION, assertSdkManifest, distributionGraph, verifyArtifactHashes } from "../../../scripts/sdk-package.mjs";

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
  });

  it("rejects changed package bytes after manifest creation", () => {
    const directory = temp();
    writeFileSync(join(directory, "framework.tgz"), "original");
    const manifest = { schemaVersion: 1, version: SDK_VERSION, sourceCommit, artifacts: [artifact("original")] };
    expect(() => verifyArtifactHashes(manifest, directory)).not.toThrow();
    writeFileSync(join(directory, "framework.tgz"), "tampered");
    expect(() => verifyArtifactHashes(manifest, directory)).toThrow(/Artifact hash mismatch/);
  });
});
