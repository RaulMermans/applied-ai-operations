import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as integration from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, "..");
const srcRoot = join(packageRoot, "src");
const sourceFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => join(dir, file)) : []);
const code = (file: string) => readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
const indexSource = code(join(srcRoot, "index.ts"));

const PUBLIC_VALUE_EXPORTS = [
  "GITHUB_APPLY_TRIAGE_TOOL_REF",
  "GITHUB_GET_ISSUE_TOOL_REF",
  "GITHUB_ISSUES_LIMITS",
  "GITHUB_ISSUES_PROVIDER_CAPABILITIES",
  "GITHUB_SIMILAR_ISSUES_TOOL_REF",
  "TRIAGE_PRIORITIES",
  "TRIAGE_PROPOSAL_SCHEMA",
  "createGitHubIssuesHttpProvider",
  "createGitHubIssuesTools",
  "issueResourceId",
  "priorityLabel",
  "sanitizeIssueText",
];

describe("public API snapshot", () => {
  it("exports exactly the approved symbols", () => {
    expect(Object.keys(integration).sort()).toEqual([...PUBLIC_VALUE_EXPORTS].sort());
  });

  it("does not use export *", () => {
    for (const file of sourceFiles(srcRoot)) expect(code(file), relative(packageRoot, file)).not.toMatch(/export\s+\*/);
    expect(indexSource).not.toMatch(/export\s+\*/);
  });

  it("does not advertise provider idempotency support", () => {
    expect(integration.GITHUB_ISSUES_PROVIDER_CAPABILITIES.providerIdempotency).toBe("none");
  });
});
