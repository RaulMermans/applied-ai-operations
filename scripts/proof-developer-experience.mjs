import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./sdk-package.mjs";
import { qualifyConsumer } from "./sdk-consumer.mjs";

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
if (git("status", "--porcelain")) throw new Error("Developer-experience proof requires a clean committed worktree");
const manifest = JSON.parse(readFileSync(join(ROOT, "docs/release/out/sdk/manifest.json"), "utf8"));
if (manifest.sourceCommit !== commit) throw new Error("SDK artifacts are not bound to current commit");
const started = Date.now();
const npm = await qualifyConsumer({ packageManager: "npm" });
const pnpm = await qualifyConsumer({ packageManager: "pnpm" });
const result = { schemaVersion: 1, suite: "aao.sprint32.developer-experience", sourceCommit: commit, passed: npm.passed && pnpm.passed, elapsedMs: Date.now() - started, consumers: [npm, pnpm] };
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (!result.passed) process.exitCode = 1;
