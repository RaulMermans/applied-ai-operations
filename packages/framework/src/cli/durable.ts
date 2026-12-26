import { DurabilityError, STORE_VERSION, StoreVersionError, createFileDurabilityStore, listDurableApprovals, listDurableRuns, inspectDurableRun, inspectApprovalRecord, upgradeFileStore } from "@aao/durability";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import { extname } from "node:path";
import { existsSync, readFileSync } from "node:fs";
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

function storeRoot(project: string): string {
  const inspected = inspection(project);
  if (!inspected.manifest) throw new CliError("AAO_CLI_INVALID_OPTION", "project manifest is invalid; run aao doctor for remediation");
  const rootPath = inspected.manifest.durability?.store.root;
  if (!rootPath) throw new CliError("AAO_CLI_INVALID_OPTION", "project has no durability.store.root; configure a local file store");
  try { return projectFile(project, rootPath); } catch { throw new CliError("AAO_CLI_FILE_NOT_READABLE", "durability root is unsafe or unavailable"); }
}

const openReadonlyStore = (project: string) => createFileDurabilityStore({ root: storeRoot(project), access: "readonly" });

/** `aao store upgrade`: the one step that moves a file store to the version of this AAO (ADR-055). It never loads the project host. */
export async function storeCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub !== "upgrade") throw new CliError("AAO_CLI_UNKNOWN_COMMAND", sub === undefined ? "missing store command (upgrade)" : `unknown command "store ${sub}"`);
  const parsed = parseOptions(rest, { values: ["--project"], booleans: ["--allow-waiting"] });
  const root = storeRoot(projectRoot(parsed, cwd));
  if (!existsSync(root)) return { exitCode: 0, stdout: "STORE_EMPTY there is nothing to upgrade\n", stderr: "" };
  let result;
  try { result = await upgradeFileStore({ root, allowWaiting: parsed.booleans.has("--allow-waiting") }); } catch (error) {
    if (error instanceof StoreVersionError || !(error instanceof DurabilityError)) throw error;
    return fail(error.code, error.code === "DURABILITY_CONCURRENT_WRITER" ? "another AAO process uses this store; stop it first" : "the store could not be read or written; nothing was upgraded", 2);
  }
  const { upgraded, unfinishedRunIds: open } = result;
  if (upgraded) return { exitCode: 0, stdout: `STORE_UPGRADED version ${STORE_VERSION}${open.length > 0 ? `, ${open.length} Runs are not finished` : ""}\n`, stderr: "" };
  if (open.length === 0) return { exitCode: 0, stdout: `STORE_READY version ${STORE_VERSION}\n`, stderr: "" };
  return fail("STORE_RUNS_NOT_FINISHED", `${open.length} Runs are not finished (${open.slice(0, 3).join(", ")}${open.length > 3 ? ", …" : ""}). Finish them with the old AAO, or accept with --allow-waiting that a Run whose Workflow changed cannot continue.`, 2);
}

export async function runsCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"] });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(projectRoot(parsed, cwd));
    const runs = await listDurableRuns(store);
    const lines = runs.map((run) => `${run.runId} ${run.status} ${run.workflowId}@${run.workflowVersion}`);
    return json(runs, `${lines.join("\n")}${lines.length > 0 ? "\n" : ""}`, 0, format);
  }
  if (sub === "inspect") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"], positionals: 1 });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(projectRoot(parsed, cwd));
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
    const store = openReadonlyStore(projectRoot(parsed, cwd));
    const records = listDurableApprovals(store);
    const lines = records.map((record) => `${record.approvalId} ${record.status} ${record.runId}`);
    return json(records, `${lines.join("\n")}${lines.length > 0 ? "\n" : ""}`, 0, format);
  }
  if (sub === "inspect") {
    const parsed = parseOptions(rest, { values: ["--format", "--project"], positionals: 1 });
    const format = formatOption(parsed, ["text", "json"], "text");
    const store = openReadonlyStore(projectRoot(parsed, cwd));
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
  const store = openReadonlyStore(root);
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
