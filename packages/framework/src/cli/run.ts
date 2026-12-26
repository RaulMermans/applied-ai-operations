// The canonical `aao` CLI (ADR-024, ADR-032, ADR-038; docs/framework/cli.md).
// One TypeScript implementation; `pnpm eval:*` are aliases to it. Eval,
// adapter, and inspect commands remain offline and read-only. Project host
// code is loaded only for commands with explicit --host and --trust-host;
// Workflow files remain inert data and execution uses the Framework API.
import type { OperatorInspectionSource } from "@aao/operator-inspection";
import { AAO_FRAMEWORK_API_VERSION } from "../version.js";
import { formatOption, parseOptions, type ParsedOptions } from "./args.js";
import { runAdaptersMatrix, runEvalAdapters } from "./eval/adapters.js";
import { proposeBaseline } from "./eval/baseline.js";
import { runEvalCi } from "./eval/ci.js";
import { EVAL_SUITES, type EvalSuiteName } from "./eval/host.js";
import { installNetworkGuard } from "./eval/network-guard.js";
import { runInspectCommand } from "./inspect.js";
import { initProject } from "./init.js";
import { isStoreVersionError } from "@aao/durability";
import { approvalsCommand, cancelCommand, resumeCommand, runsCommand, storeCommand } from "./durable.js";
import { doctorCommand, listCommand, runProjectCommand } from "./project.js";
import { studioCommand } from "./studio.js";
import { CliError, cliErrorResult, safeLine, type CliResult, type CommandOutput } from "./output.js";
import { compileWorkflowFile, validateWorkflowFile } from "./workflow.js";

export const HELP = `aao — Applied AI Operations CLI (framework API v${AAO_FRAMEWORK_API_VERSION})

Usage:
  aao init <project-name> [--template lookup|outbox]
  aao doctor [--project <dir>] [--format text|json] [--host <compiled-entry> --trust-host]
  aao workflow list [--project <dir>] [--format text|json] [--host <compiled-entry> --trust-host]
  aao run <workflow-id> --input <project-relative-json> --host <compiled-entry> --trust-host [--run-id <id>] [--version <semver>] [--format text|json]
  aao resume <run-id> --host <compiled-entry> --trust-host [--version <semver>] [--format text|json]
  aao runs list [--project <dir>] [--format text|json]
  aao runs inspect <run-id> [--project <dir>] [--format text|json]
  aao approvals list [--project <dir>] [--format text|json]
  aao approvals inspect <approval-id> [--project <dir>] [--format text|json]
  aao approvals approve <approval-id> --host <compiled-entry> --trust-host [--format text|json]
  aao approvals reject <approval-id> --host <compiled-entry> --trust-host [--format text|json]
  aao cancel <run-id> --host <compiled-entry> --trust-host [--format text|json]
  aao store upgrade [--project <dir>] [--allow-waiting]
  aao workflow validate <file> [--format text|json]
  aao workflow compile <file> [--format json]
  aao eval ci [--suite foundation|corrections] [--format text|json] [--verbose] [--git-sha <sha>] [--root <dir>]
  aao eval adapters [--format text|json]
  aao eval baseline propose --id <baseline-id> --version <version> [--suite foundation|corrections] [--root <dir>]
  aao adapters matrix [--format json|markdown]
  aao inspect companies [--format text|json]
  aao inspect packs [--company <company-id>] [--format text|json]
  aao inspect workflows [--format text|json]
  aao inspect runs [--company <company-id>] [--status <status>] [--limit <n>] [--format text|json]
  aao inspect run <run-id> [--view default|nodes|timeline] [--format text|json]
  aao inspect readiness --company <company-id> --pack <pack-ref> [--format text|json]
  aao inspect evals [--company <company-id>] [--pack <pack-ref>] [--run <run-id>] [--format text|json]
  aao inspect approvals [<approval-id>] [--format text|json]
  aao inspect overview [--format text|json]
  aao studio [--demo | --project <dir>] [--port <n>]
  aao --help

Workflow files are .yaml, .yml, or .json. Project execution requires explicit trusted host selection.
eval ci and eval baseline read evals/ under --root (default: the current directory).
eval adapters and adapters matrix verify the official adapters against the canonical
conformance suite shipped with @aao/adapters, so they read no project files.
inspect commands project read-only metadata from validated AAO contracts and evidence.
Every Eval, adapter, and inspect command runs offline and never writes files.

Exit codes: existing commands retain 0 success and 1 failure. New commands use 0 success,
2 validation failure, 3 approval waiting, 4 authorization denial, 5 runtime failure.
`;

export interface CliContext {
  /** Base for relative workflow paths and the default eval root. */
  cwd: string;
  /** Optional host-supplied read-only inspection source. */
  inspectionSource?: OperatorInspectionSource;
}

const ok = (output: CommandOutput): CliResult => ({ exitCode: output.exitCode, stdout: output.output, stderr: "" });
const isHelp = (args: readonly string[]) => args.includes("--help") || args.includes("-h");

/** Eval and inspect commands run under the offline guard: any network attempt fails the command, whatever it printed. */
async function offline(command: () => Promise<CommandOutput>): Promise<CliResult> {
  const guard = installNetworkGuard();
  try {
    const result = ok(await command());
    const attempts = guard.attempts();
    return attempts.length > 0 ? { exitCode: 1, stdout: result.stdout, stderr: `AAO_EVAL_NETWORK_FORBIDDEN: ${attempts.join(", ")}\n` } : result;
  } finally {
    guard.uninstall();
  }
}

async function workflowCommand(args: readonly string[], context: CliContext): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub === "list") return listCommand(rest, context.cwd);
  if (sub === "validate") {
    const parsed = parseOptions(rest, { values: ["--format"], positionals: 1 });
    return ok(validateWorkflowFile({ cwd: context.cwd, file: parsed.positionals[0]!, format: formatOption(parsed, ["text", "json"], "text") }));
  }
  if (sub === "compile") {
    const parsed = parseOptions(rest, { values: ["--format"], positionals: 1 });
    formatOption(parsed, ["json"], "json");
    return compileWorkflowFile({ cwd: context.cwd, file: parsed.positionals[0]! });
  }
  throw new CliError("AAO_CLI_UNKNOWN_COMMAND", sub === undefined ? "missing workflow command (validate | compile)" : `unknown command "workflow ${sub}"`);
}

function suiteOption(parsed: ParsedOptions): EvalSuiteName {
  const suite = parsed.values["--suite"] ?? "foundation";
  if (!Object.hasOwn(EVAL_SUITES, suite)) throw new CliError("AAO_CLI_INVALID_OPTION", `--suite must be ${Object.keys(EVAL_SUITES).join(" or ")}`);
  return suite as EvalSuiteName;
}

async function evalCommand(args: readonly string[], context: CliContext): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub === "ci") {
    const parsed = parseOptions(rest, { values: ["--format", "--git-sha", "--root", "--suite"], booleans: ["--verbose"] });
    const format = formatOption(parsed, ["text", "json"], "text");
    const root = parsed.values["--root"] ?? context.cwd;
    const gitSha = parsed.values["--git-sha"];
    return offline(() => runEvalCi({ root, suite: suiteOption(parsed), format, verbose: parsed.booleans.has("--verbose"), ...(gitSha !== undefined ? { gitSha } : {}) }));
  }
  if (sub === "adapters") {
    const parsed = parseOptions(rest, { values: ["--format"] });
    const format = formatOption(parsed, ["text", "json"], "text");
    return offline(() => runEvalAdapters({ format }));
  }
  if (sub === "baseline") {
    const [action, ...options] = rest;
    if (action !== "propose") throw new CliError("AAO_CLI_UNKNOWN_COMMAND", action === undefined ? "missing baseline command (propose)" : `unknown command "eval baseline ${action}"`);
    const parsed = parseOptions(options, { values: ["--id", "--version", "--root", "--suite"] });
    const id = parsed.values["--id"];
    const version = parsed.values["--version"];
    if (id === undefined || version === undefined) throw new CliError("AAO_CLI_MISSING_ARGUMENT", "eval baseline propose requires --id <baseline-id> --version <version>");
    return offline(() => proposeBaseline({ root: parsed.values["--root"] ?? context.cwd, id, version, suite: suiteOption(parsed) }));
  }
  throw new CliError("AAO_CLI_UNKNOWN_COMMAND", sub === undefined ? "missing eval command (ci | adapters | baseline propose)" : `unknown command "eval ${sub}"`);
}

/** `aao adapters matrix`: renders the generated compatibility matrix. It loads no adapter from the command line. */
async function adaptersCommand(args: readonly string[]): Promise<CliResult> {
  const [sub, ...rest] = args;
  if (sub !== "matrix") throw new CliError("AAO_CLI_UNKNOWN_COMMAND", sub === undefined ? "missing adapters command (matrix)" : `unknown command "adapters ${sub}"`);
  const parsed = parseOptions(rest, { values: ["--format"] });
  const format = parsed.values["--format"] ?? "json";
  if (format !== "json" && format !== "markdown") throw new CliError("AAO_CLI_INVALID_OPTION", "--format must be json or markdown");
  return offline(() => runAdaptersMatrix({ format }));
}

async function inspectCommand(args: readonly string[], context: CliContext): Promise<CliResult> {
  return offline(() => runInspectCommand(args, context.inspectionSource));
}

/**
 * Runs one CLI invocation and returns what to print. Never throws: usage
 * errors become `ERROR <code>` on stderr with exit 1, and an unexpected
 * failure becomes `AAO_CLI_INTERNAL_ERROR` — never a stack trace, secret,
 * or raw provider error.
 */
export async function runCli(argv: readonly string[], context: CliContext): Promise<CliResult> {
  const args = argv.filter((arg) => arg !== "--");
  try {
    if (args.length === 0) return { exitCode: 1, stdout: "", stderr: HELP };
    if (isHelp(args)) return { exitCode: 0, stdout: HELP, stderr: "" };
    const [group, ...rest] = args;
    if (group === "workflow") return await workflowCommand(rest, context);
    if (group === "init") { const parsed = parseOptions(rest, { positionals: 1, values: ["--template"] }); return initProject(context.cwd, parsed.positionals[0]!, parsed.values["--template"]); }
    if (group === "doctor") return await doctorCommand(rest, context.cwd);
    if (group === "run") return await runProjectCommand(rest, context.cwd);
    if (group === "resume") return await resumeCommand(rest, context.cwd);
    if (group === "runs") return await runsCommand(rest, context.cwd);
    if (group === "store") return await storeCommand(rest, context.cwd);
    if (group === "approvals") return await approvalsCommand(rest, context.cwd);
    if (group === "cancel") return await cancelCommand(rest, context.cwd);
    if (group === "eval") return await evalCommand(rest, context);
    if (group === "adapters") return await adaptersCommand(rest);
    if (group === "inspect") return await inspectCommand(rest, context);
    if (group === "studio") return await studioCommand(rest, context.cwd);
    if (group?.startsWith("-")) throw new CliError("AAO_CLI_UNKNOWN_OPTION", `unknown option ${group}`);
    throw new CliError("AAO_CLI_UNKNOWN_COMMAND", `unknown command "${group}"`);
  } catch (error) {
    if (error instanceof CliError) {
      const result = cliErrorResult(error);
      return ["init", "store", "doctor", "run", "resume", "runs", "approvals", "cancel"].includes(args[0] ?? "") || (args[0] === "workflow" && args[1] === "list") ? { ...result, exitCode: 2 } : result;
    }
    // The one store error that is written for the operator.
    if (isStoreVersionError(error)) return { exitCode: 2, stdout: "", stderr: `ERROR DURABILITY_STORE_VERSION: ${safeLine(error.message)}\n` };
    const result = cliErrorResult(new CliError("AAO_CLI_INTERNAL_ERROR", "the command failed unexpectedly"));
    return args[0] === "run" ? { ...result, exitCode: 5 } : result;
  }
}
