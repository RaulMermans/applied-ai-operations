import { createFileDurabilityStore, listDurableApprovals, listDurableRuns, inspectDurableRun, inspectApprovalRecord } from "@aao/durability";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import { extname } from "node:path";
import { readFileSync } from "node:fs";
import { formatOption, parseOptions } from "./args.js";
import { CliError, safeLine, type CliResult } from "./output.js";
import { inspection, loadHost } from "./project.js";
import { projectFile } from "../project/index.js";

const json = (body: unknown, text: string, exitCode: CliResult["exitCode"] = 0, format: "text" | "json"): CliResult => ({
  exitCode,
  stdout: format === "json" ? `${JSON.stringify(body, null, 2)}\n` : text,
  stderr: "",
});
const fail = (code: string, message: string, exitCode: CliResult["exitCode"]): CliResult => ({ exitCode, stdout: "", stderr: `ERROR ${code}: ${safeLine(message)}\n` });

function projectRoot(args: ReturnType<typeof parseOptions>, cwd: string): string {
  return args.values["--project"] ?? cwd;
}

function openReadonlyStore(cwd: string, project: string) {
  const inspected = inspection(project);
  if (!inspected.manifest) throw new CliError("AAO_CLI_INVALID_OPTION", "project manifest is invalid; run aao doctor for remediation");
  const rootPath = inspected.manifest.durability?.store.root;
  if (!rootPath) throw new CliError("AAO_CLI_INVALID_OPTION", "project has no durability.store.root; configure a local file store");
  let absolute: string;
  try { absolute = projectFile(project, rootPath); } catch { throw new CliError("AAO_CLI_FILE_NOT_READABLE", "durability root is unsafe or unavailable"); }
  return createFileDurabilityStore({ root: absolute, access: "readonly" });
}

export async function runsCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"] });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(cwd, projectRoot(parsed, cwd));
    const runs = await listDurableRuns(store);
    const lines = runs.map((run) => `${run.runId} ${run.status} ${run.workflowId}@${run.workflowVersion}`);
    return json(runs, `${lines.join("\n")}${lines.length > 0 ? "\n" : ""}`, 0, format);
  }
  if (sub === "inspect") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"], positionals: 1 });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(cwd, projectRoot(parsed, cwd));
    const view = await inspectDurableRun(store, parsed.positionals[0]!);
    if (!view) return fail("DURABLE_RUN_NOT_FOUND", "no persisted run with that id", 2);
    return json(view, `${view.status} ${view.runId} ${view.workflowId}@${view.workflowVersion} checkpoint ${view.checkpoint.sequence}\n`, 0, format);
  }
  throw new CliError("AAO_CLI_UNKNOWN_COMMAND", sub === undefined ? "missing runs command (list | inspect)" : `unknown command "runs ${sub}"`);
}

export async function approvalsCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"] });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(cwd, projectRoot(parsed, cwd));
    const records = listDurableApprovals(store);
    const lines = records.map((record) => `${record.approvalId} ${record.status} ${record.runId}`);
    return json(records, `${lines.join("\n")}${lines.length > 0 ? "\n" : ""}`, 0, format);
  }
  if (sub === "inspect") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"], positionals: 1 });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(cwd, projectRoot(parsed, cwd));
    const record = store.approvals.get(parsed.positionals[0]!);
    if (!record) return fail("APPROVAL_NOT_FOUND", "no persisted approval with that id", 2);
    const view = inspectApprovalRecord(record);
    return json(view, `${view.status} ${view.approvalId} fingerprint ${view.requestFingerprint}\n`, 0, format);
  }
  if (sub === "approve" || sub === "reject") {
    const parsed = parseOptions(rest, { values: ["--format", "--project", "--host"], booleans: ["--trust-host"], positionals: 1 });
    const format = formatOption(parsed, ["text", "json"], "text");
    const root = projectRoot(parsed, cwd);
    const inspected = inspection(root);
    if (!inspected.manifest) return fail("PROJECT_MANIFEST_INVALID", "run aao doctor for project remediation", 2);
    const host = await loadHost(root, inspected.manifest, parsed.values["--host"], parsed.booleans.has("--trust-host"));
    if (!host.attestedPrincipal) return fail("PROJECT_PRINCIPAL_REQUIRED", "trusted host must return attestedPrincipal for approval decisions", 2);
    try {
      const record = sub === "approve"
        ? host.app.approvals.approve(parsed.positionals[0]!, host.attestedPrincipal)
        : host.app.approvals.reject(parsed.positionals[0]!, host.attestedPrincipal);
      return json(inspectApprovalRecord(record), `${record.status} ${record.approvalId}\n`, 0, format);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String((error as { code: string }).code) : "APPROVAL_RESOLUTION_FAILED";
      const denial = code.includes("ELIGIBLE") || code.includes("HUMAN") || code.includes("AUTHORIZED") || code === "APPROVAL_RESOLVER_NOT_ELIGIBLE";
      return fail(code, "approval decision was refused by canonical Governance", denial ? 4 : 5);
    }
  }
  throw new CliError("AAO_CLI_UNKNOWN_COMMAND", sub === undefined ? "missing approvals command (list | inspect | approve | reject)" : `unknown command "approvals ${sub}"`);
}

export async function resumeCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const parsed = parseOptions(args, { values: ["--format", "--project", "--host", "--version"], booleans: ["--trust-host"], positionals: 1 });
  const format = formatOption(parsed, ["text", "json"], "text");
  const root = projectRoot(parsed, cwd);
  const inspected = inspection(root);
  const manifest = inspected.manifest;
  if (!manifest) return fail("PROJECT_MANIFEST_INVALID", "run aao doctor for project remediation", 2);
  const runId = parsed.positionals[0]!;
  const store = openReadonlyStore(cwd, root);
  const view = await inspectDurableRun(store, runId);
  if (!view) return fail("DURABLE_RUN_NOT_FOUND", "no persisted run with that id", 2);
  const matches = manifest.workflows.filter((item) => item.id === view.workflowId && (parsed.values["--version"] === undefined ? item.version === view.workflowVersion : item.version === parsed.values["--version"]));
  if (matches.length !== 1) return fail(matches.length === 0 ? "PROJECT_WORKFLOW_UNKNOWN" : "PROJECT_WORKFLOW_AMBIGUOUS", "resume requires the original registered workflow identity", 2);
  const item = matches[0]!;
  const host = await loadHost(root, manifest, parsed.values["--host"], parsed.booleans.has("--trust-host"));
  const source = readFileSync(projectFile(root, item.source), "utf8");
  const compiled = compileWorkflowSource(source, extname(item.source) === ".json" ? "json" : "yaml");
  if (!compiled.ok) return fail("PROJECT_WORKFLOW_INVALID", "registered workflow failed canonical compilation", 2);
  const prepared = host.app.prepareWorkflow(compiled.plan.workflow);
  const started = process.hrtime.bigint();
  const result = await prepared.resume(runId);
  const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  const status = result.execution?.run.status ?? "UNKNOWN";
  const failureCode = result.ok ? null : (typeof result.failure.details?.durabilityCode === "string" ? result.failure.details.durabilityCode : result.failure.executorFailure?.code ?? result.failure.code);
  const body = { runId, workflow: { id: item.id, version: item.version }, planFingerprint: prepared.planFingerprint, status, outcome: status === "COMPLETED" ? "completed" : status === "WAITING_FOR_APPROVAL" ? "waiting_for_approval" : status === "CANCELLED" ? "cancelled" : "failed", failureCode, durationMs, result: result.ok && status === "COMPLETED" ? result.output ?? null : null };
  const denial = failureCode === "DURABLE_RUN_OWNER_MISMATCH" || failureCode?.includes("AUTHORIZATION") || failureCode === "APPROVAL_REQUESTER_NOT_AUTHORIZED";
  const exitCode: CliResult["exitCode"] = result.ok && status === "COMPLETED" ? 0 : status === "WAITING_FOR_APPROVAL" ? 3 : denial ? 4 : result.ok ? 0 : 5;
  return json(body, `${status} ${item.id}@${item.version} run ${runId}${failureCode ? ` (${failureCode})` : ""}\n`, exitCode, format);
}

export async function cancelCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const parsed = parseOptions(args, { values: ["--format", "--project", "--host"], booleans: ["--trust-host"], positionals: 1 });
  const format = formatOption(parsed, ["text", "json"], "text");
  const root = projectRoot(parsed, cwd);
  const inspected = inspection(root);
  if (!inspected.manifest) return fail("PROJECT_MANIFEST_INVALID", "run aao doctor for project remediation", 2);
  const host = await loadHost(root, inspected.manifest, parsed.values["--host"], parsed.booleans.has("--trust-host"));
  const result = await host.app.cancel(parsed.positionals[0]!);
  if (!result.ok) return fail(result.failure.code, result.failure.message, 5);
  return json({ runId: parsed.positionals[0], cancelled: true }, `CANCEL_REQUESTED ${parsed.positionals[0]}\n`, 0, format);
}
