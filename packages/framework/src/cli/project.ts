import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import type { Principal } from "@aao/contracts";
import type { AAOApp } from "../app.js";
import { inspectProject, projectFile, type ProjectManifest, type ProjectInspection } from "../project/index.js";
import { formatOption, parseOptions } from "./args.js";
import { CliError, safeLine, type CliResult } from "./output.js";

import { AAO_SDK_PRERELEASE } from "../sdk-identity.js";

const SDK_VERSION = AAO_SDK_PRERELEASE;
export interface Host { app: AAOApp; registrations: ProjectManifest["workflows"]; attestedPrincipal?: Principal }
const output = (body: unknown, format: "text" | "json", text: string, exitCode: CliResult["exitCode"] = 0): CliResult => ({ exitCode, stdout: format === "json" ? `${JSON.stringify(body, null, 2)}\n` : text, stderr: "" });
const error = (code: string, message: string, exitCode: CliResult["exitCode"]): CliResult => ({ exitCode, stdout: "", stderr: `ERROR ${code}: ${safeLine(message)}\n` });

export function inspection(root: string): ProjectInspection { return inspectProject(root, SDK_VERSION); }
function requiredManifest(result: ProjectInspection): ProjectManifest {
  if (!result.manifest || result.status === "BLOCKED") throw new CliError("AAO_CLI_INVALID_OPTION", "project is blocked; run aao doctor for remediation");
  return result.manifest;
}
function selectedHost(root: string, manifest: ProjectManifest, entry: string | undefined, trusted: boolean): string {
  if (!trusted || !entry) throw new CliError("AAO_CLI_INVALID_OPTION", "host execution requires --host <compiled-entry> --trust-host");
  if (entry !== manifest.host.entry && entry !== manifest.host.reviewEntry) throw new CliError("AAO_CLI_INVALID_OPTION", "selected host must exactly match a project manifest host entry");
  try {
    const file = projectFile(root, entry);
    if (extname(file) !== ".js" || !lstatSync(file).isFile()) throw new Error("unsupported host");
    return file;
  } catch { throw new CliError("AAO_CLI_FILE_NOT_READABLE", "trusted host path is unsafe or unavailable"); }
}
export async function loadHost(root: string, manifest: ProjectManifest, entry: string | undefined, trusted: boolean): Promise<Host> {
  const file = selectedHost(root, manifest, entry, trusted);
  let host: unknown;
  try {
    const module: unknown = await import(pathToFileURL(file).href);
    const factory = (module as { createProjectHost?: unknown }).createProjectHost;
    if (typeof factory !== "function") throw new Error("missing factory");
    host = await factory();
  } catch { throw new CliError("AAO_CLI_INTERNAL_ERROR", "trusted host failed to initialize; inspect local host code"); }
  if (!host || typeof host !== "object") throw new CliError("AAO_CLI_INVALID_OPTION", "trusted host returned an invalid registration");
  const candidate = host as Partial<Host>;
  if (!candidate.app || candidate.app.apiVersion !== 1 || typeof candidate.app.prepareWorkflow !== "function" || !Array.isArray(candidate.registrations)) throw new CliError("AAO_CLI_INVALID_OPTION", "trusted host must return a Framework app and workflow registrations");
  if (candidate.attestedPrincipal !== undefined && (typeof candidate.attestedPrincipal !== "object" || candidate.attestedPrincipal === null || typeof candidate.attestedPrincipal.id !== "string" || typeof candidate.attestedPrincipal.type !== "string")) {
    throw new CliError("AAO_CLI_INVALID_OPTION", "trusted host attestedPrincipal must be a principal");
  }
  const expected = manifest.workflows.map((item) => `${item.id}@${item.version}:${item.source}`).sort();
  const actual = candidate.registrations.map((item) => `${item.id}@${item.version}:${item.source}`).sort();
  if (expected.length !== actual.length || expected.some((item, index) => item !== actual[index])) throw new CliError("AAO_CLI_INVALID_OPTION", "trusted host registrations differ from the project manifest");
  return candidate as Host;
}

export async function doctorCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const parsed = parseOptions(args, { values: ["--format", "--host", "--project"], booleans: ["--trust-host"] });
  const format = formatOption(parsed, ["text", "json"], "text");
  const root = parsed.values["--project"] ?? cwd;
  const result = inspection(root);
  if (parsed.values["--host"] || parsed.booleans.has("--trust-host")) {
    const manifest = requiredManifest(result);
    await loadHost(root, manifest, parsed.values["--host"], parsed.booleans.has("--trust-host"));
    const verified = { ...result, status: "NOT_VERIFIED", diagnostics: [...result.diagnostics.filter((item) => item.code !== "PROJECT_HOST_NOT_VERIFIED"), { code: "PROJECT_CAPABILITIES_NOT_VERIFIED", component: manifest.host.entry, status: "NOT_VERIFIED", severity: "info", explanation: "Host registrations match the manifest; Tool capability and principal authorization require a real Run.", remediation: "Run the workflow with a safe input under the trusted host." }], workflows: result.workflows.map((item) => ({ ...item, status: "NOT_VERIFIED", evidence: "trusted_host_registration" })) };
    return output(verified, format, `NOT_VERIFIED ${manifest.id}: trusted host registrations match; execution is not proven\n`);
  }
  const lines = result.diagnostics.map((item) => `${item.status} ${item.code} ${item.component}: ${item.explanation} ${item.remediation}`);
  return output(result, format, `${result.status} ${result.manifest?.id ?? "project"}\n${lines.join("\n")}\n`, result.status === "BLOCKED" ? 2 : 0);
}

export async function listCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const parsed = parseOptions(args, { values: ["--format", "--host", "--project"], booleans: ["--trust-host"] });
  const format = formatOption(parsed, ["text", "json"], "text");
  const root = parsed.values["--project"] ?? cwd;
  const result = inspection(root);
  const manifest = result.manifest;
  if (!manifest) throw new CliError("AAO_CLI_INVALID_OPTION", "project manifest is invalid; run aao doctor for remediation");
  if (parsed.values["--host"] || parsed.booleans.has("--trust-host")) {
    await loadHost(root, manifest, parsed.values["--host"], parsed.booleans.has("--trust-host"));
    result.workflows.forEach((item) => { if (item.status === "NOT_VERIFIED") (item as { evidence: string }).evidence = "trusted_host_registration"; });
  }
  const lines = result.workflows.map((item) => `${item.id}@${item.version} ${item.status} ${item.source}`);
  return output(result.workflows, format, `${lines.join("\n")}\n`);
}

export async function runProjectCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const parsed = parseOptions(args, { values: ["--input", "--format", "--host", "--project", "--version", "--run-id"], booleans: ["--trust-host"], positionals: 1 });
  const format = formatOption(parsed, ["text", "json"], "text");
  const inputPath = parsed.values["--input"];
  if (!inputPath) return error("PROJECT_INPUT_REQUIRED", "provide --input <project-relative-json>", 2);
  const root = parsed.values["--project"] ?? cwd;
  const inspected = inspection(root);
  const manifest = inspected.manifest;
  if (!manifest) return error("PROJECT_MANIFEST_INVALID", "run aao doctor for project remediation", 2);
  const matches = manifest.workflows.filter((item) => item.id === parsed.positionals[0] && (parsed.values["--version"] === undefined || item.version === parsed.values["--version"]));
  if (matches.length !== 1) return error(matches.length === 0 ? "PROJECT_WORKFLOW_UNKNOWN" : "PROJECT_WORKFLOW_AMBIGUOUS", "select one registered workflow ID and exact --version", 2);
  if (inspected.status === "BLOCKED") return error("PROJECT_NOT_READY", "run aao doctor for project remediation", 2);
  const item = matches[0]!;
  let input: unknown;
  try {
    const file = projectFile(root, inputPath);
    const stat = lstatSync(file);
    if (!stat.isFile() || extname(file) !== ".json" || stat.size > 1024 * 1024) throw new Error("invalid input");
    input = JSON.parse(readFileSync(file, "utf8"));
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be object");
  } catch { return error("PROJECT_INPUT_INVALID", "input must be a readable project-relative JSON object under 1 MiB", 2); }
  const host = await loadHost(root, manifest, parsed.values["--host"], parsed.booleans.has("--trust-host"));
  const source = readFileSync(projectFile(root, item.source), "utf8");
  const compiled = compileWorkflowSource(source, extname(item.source) === ".json" ? "json" : "yaml");
  if (!compiled.ok) return error("PROJECT_WORKFLOW_INVALID", "registered workflow failed canonical compilation", 2);
  const prepared = host.app.prepareWorkflow(compiled.plan.workflow);
  const runId = parsed.values["--run-id"] ?? randomUUID();
  const started = process.hrtime.bigint();
  const result = await prepared.execute({ runId, initialState: { runId, revision: 0, values: { request: input as never } } });
  const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  const status = result.execution?.run.status ?? "UNKNOWN";
  const failureCode = result.ok ? null : (typeof result.failure.details?.durabilityCode === "string" ? result.failure.details.durabilityCode : result.failure.executorFailure?.code ?? result.failure.code);
  const continuation = status === "WAITING_FOR_APPROVAL"
    ? (host.app.durable ? `Waiting for approval. Inspect with aao approvals list, then aao resume ${runId} --host <entry> --trust-host.` : "Process-local approval wait; enable durability on createAAO to continue after this process exits.")
    : null;
  const body = { runId, workflow: { id: item.id, version: item.version }, planFingerprint: prepared.planFingerprint, status, outcome: status === "COMPLETED" ? "completed" : status === "WAITING_FOR_APPROVAL" ? "waiting_for_approval" : status === "CANCELLED" ? "cancelled" : "failed", failureCode, approvalState: status === "WAITING_FOR_APPROVAL" ? "waiting" : null, traceReference: null, durationMs, modelUsage: null, result: result.ok && status === "COMPLETED" ? result.output ?? null : null, continuation, durable: host.app.durable };
  const denial = body.failureCode?.includes("AUTHORIZATION") || body.failureCode === "APPROVAL_REQUESTER_NOT_AUTHORIZED" || body.failureCode === "DURABLE_RUN_OWNER_MISMATCH";
  const exitCode: CliResult["exitCode"] = result.ok && status === "COMPLETED" ? 0 : status === "WAITING_FOR_APPROVAL" ? 3 : denial ? 4 : 5;
  return output(body, format, `${status} ${item.id}@${item.version} run ${runId}${body.failureCode ? ` (${body.failureCode})` : ""}\n${body.continuation ?? ""}\n`, exitCode);
}
