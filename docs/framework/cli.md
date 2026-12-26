# The `aao` CLI

## Project commands

The installed `@aao/framework` binary supports `aao init <project-name> [--template lookup|outbox]`, `aao doctor [--format json]`, `aao workflow list [--format json]`, and `aao run <id> --input <project-relative-json> --host <compiled-entry> --trust-host [--version <semver>] [--format json]`. `--project <dir>` selects a project directory for doctor, list, and run. `init` stages a TypeScript starter: `lookup` (the default) is one read-only lookup, and `outbox` is a Case Workspace with an editable approval, ready for Studio ([quickstart](quickstart.md)). It writes to a private folder first and publishes it with one directory rename. It does not install dependencies, execute code, or contact a registry.

`doctor` and `workflow list` read the versioned project manifest and compile registered Workflow data without importing a host. `--host ... --trust-host` explicitly executes the selected local `.js` host and verifies exact Workflow registrations. This code has the local process's authority and is not sandboxed. The host must provide a `createAAO()` app; principal resolution, Tool handlers, Governance, and model adapters stay in trusted code. Static inspection may say `NOT_VERIFIED`; a host registration check still cannot prove Tool authorization before a real Run.

`run` accepts a JSON object smaller than 1 MiB from within the project, uses the registered Workflow and selected host, and returns the canonical Runtime outcome. Its JSON mode writes only structured output to stdout. Exit codes: `0` completed, `2` project/input/selection validation failure, `3` approval waiting, `4` authorization denial, `5` runtime failure. Existing CLI commands retain their `0`/`1` behavior.

When the trusted host constructed `createAAO({ durability })` and the project declares `durability.store.kind: "file"`, an approval wait is persisted. Later processes may:

```text
aao runs list --format json
aao runs inspect <run-id> --format json
aao approvals list --format json
aao approvals inspect <approval-id> --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume <run-id> --host dist/requester-host.js --trust-host --format json
aao cancel <run-id> --host dist/host.js --trust-host --format json
aao store upgrade [--allow-waiting]
```

`aao store upgrade` moves the local store to the version of this AAO ([ADR-055](../decisions/ADR-055-store-version.md)). Every other command, Studio, and the project host refuse a store of another version with `DURABILITY_STORE_VERSION` and exit code `2`. The upgrade refuses while another process holds the store, and while Runs are not finished. With `--allow-waiting` it goes on, but a waiting Run whose Workflow changed cannot continue afterwards.

List/inspect open the store read-only and never import host code. `aao runs inspect` includes `externalActions` when the Run journaled a governed external action. Approve, reject, resume, and cancel require `--host` matching `host.entry` or optional `host.reviewEntry` plus `--trust-host`. The reviewer identity is `createProjectHost().attestedPrincipal`. In-memory hosts still wait in-process only. There is no separate external-execution CLI.

`aao` is the single, canonical command line for AAO. It is TypeScript in `packages/framework/src/cli/`, compiled to `packages/framework/dist/cli/main.js`, which is the `@aao/framework` package `bin`. There is one implementation; the repository's `pnpm eval:*` scripts are aliases to it. See [ADR-024](../decisions/ADR-024-public-framework-surface.md).

## Command tree

```text
aao
├── init <project-name> [--template lookup|outbox]
├── doctor [--project <dir>] [--format text|json] [--host <entry> --trust-host]
├── run <workflow-id> --input <json> --host <entry> --trust-host [--run-id <id>] [--version <semver>] [--format text|json]
├── resume <run-id> --host <entry> --trust-host [--version <semver>] [--format text|json]
├── cancel <run-id> --host <entry> --trust-host [--format text|json]
├── store
│   └── upgrade [--project <dir>] [--allow-waiting]
├── runs
│   ├── list [--project <dir>] [--format text|json]
│   └── inspect <run-id> [--project <dir>] [--format text|json]
├── approvals
│   ├── list [--project <dir>] [--format text|json]
│   ├── inspect <approval-id> [--project <dir>] [--format text|json]
│   ├── approve <approval-id> --host <entry> --trust-host [--format text|json]
│   └── reject <approval-id> --host <entry> --trust-host [--format text|json]
├── workflow
│   ├── list [--project <dir>] [--format text|json] [--host <entry> --trust-host]
│   ├── validate <file> [--format text|json]
│   └── compile  <file> [--format json]
├── eval
│   ├── ci        [--suite foundation|corrections] [--format text|json] [--verbose] [--git-sha <sha>] [--root <dir>]
│   ├── adapters  [--format text|json]
│   └── baseline
│       └── propose --id <baseline-id> --version <version> [--root <dir>]
├── adapters
│   └── matrix    [--format json|markdown]
├── studio [--demo | --project <dir>] [--port <n>]
└── --help
```

`aao studio` starts the optional control-plane Studio host when `@aao/control-plane` resolves from the project or the CLI install. It does not add frontend dependencies to the Framework SDK. An SDK-only install exits `AAO_STUDIO_UNAVAILABLE`. `--demo` is inspection-only. `--project <dir>` enables host-attested requester/reviewer operations through the canonical Framework API when the trusted host is configured. Tokens are printed on stdout and must be pasted into Studio; they are not placed in URLs. See [Studio installation](../release/studio-installation.md).

`aao --help` lists the complete command tree, including the `inspect` commands. Every option is declared per command; an unknown or duplicate option or surplus argument is an error.

## Installation and local use

The package is not on npm. The [quickstart](quickstart.md) installs it from packed archives. In the repository:

```sh
pnpm install --frozen-lockfile
pnpm aao --help                                   # builds the framework closure, then runs the CLI
pnpm aao workflow validate path/to/workflow.yaml  # relative to the repository root

pnpm build                                        # or build once, then call the compiled CLI directly
node packages/framework/dist/cli/main.js --help
```

## Workflow commands

Both commands run the canonical Workflow DSL pipeline, `compileWorkflowSource`: parse, then `WorkflowSchema`, then semantic validation, then compile. The CLI has no parser of its own.

- **Files are inert data.** Validation and compilation never execute a Workflow file. Project execution requires the explicit trusted host boundary described above.
- **Accepted files.** Files must be `.yaml`, `.yml`, or `.json`, at most 1 MiB.

```text
$ aao workflow validate approved-update.yaml
VALID cli.approved-update@1.0.0

$ aao workflow validate broken.yaml
INVALID broken.yaml
  DUPLICATE_NODE_ID node=start: Node id "start" is used by more than one node.
  UNREACHABLE_NODE node=orphan: Node "orphan" is not reachable from entryNodeId "start".
```

Diagnostics are the compiler's canonical `WorkflowDiagnostic`s: code, then `node=` / `edge=` / `path=` anchors, then the message. Each is one line, because a parser message can echo source text, so only its first line is printed. At most 50 are shown. `--format json` prints `{ "valid": true, "workflow": { "id", "version" } }` or `{ "valid": false, "diagnostics": [...] }`.

`aao workflow compile <file>` prints the canonical `CompiledWorkflowPlan` as JSON on stdout and writes no file. Redirect it if you want one. On failure stdout stays empty and the diagnostics go to stderr.

## Eval commands

`eval ci` and `eval baseline propose` read the committed assets under `<root>/evals/`. `--root` defaults to the current directory, so run them from the repository root. `eval adapters` reads no project files. The canonical adapter conformance suite ships with `@aao/adapters`, and the official subjects come from explicit package exports, so it runs from any directory. No command writes a file.

| Command | Alias | Does |
| --- | --- | --- |
| `aao eval ci` | `pnpm eval:ci` | The deterministic quality gate: verify fixture pins → run the foundation dataset → suite report → compare with the approved baseline → apply the `foundation-ci` policy ([eval analytics & CI](../architecture/eval-analytics-ci.md)) |
| `aao eval adapters` | `pnpm eval:adapters` | [Adapter conformance](../architecture/adapter-contract.md) (contract v1, conformance v1) of the native references, the MCP connector, and the Vercel AI SDK adapter through the public `verifyAdapterConformance`, plus semantic portability. LangGraph is listed only as deferred. It is not an adapter |
| `aao adapters matrix [--format json\|markdown]` | — | Prints the generated [compatibility matrix](adapter-compatibility.md) from manifests and fresh conformance reports. The committed `docs/generated/adapter-compatibility.json` and `docs/framework/adapter-compatibility.md` are this output, and a test fails on drift. It never loads an adapter from the command line |
| `aao eval baseline propose --id <id> --version <v>` | `pnpm eval:baseline:propose -- --id <id> --version <v>` | Print a baseline *proposal*. A human reviews it, commits it as a new baseline version, and re-pins the policy |

- **The candidate is always built from evidence.** No command accepts a caller-supplied suite report, and the gate re-checks [report integrity](../architecture/eval-analytics-ci.md#report-integrity-sprint-19).
- **Offline.** A guard refuses `fetch`, socket connections, and DNS lookups for the whole command. Any attempt prints `AAO_EVAL_NETWORK_FORBIDDEN` and exits 1. No API key, OAuth, provider, remote MCP server, or model judge is involved. The MCP verification server is a local stdio child process, which is not network access.
- **Output.** `aao eval ci` and baseline proposals are unchanged from Sprint 18. Since Sprint 20, `aao eval adapters` reports public `AdapterConformanceReport` v1 outcomes (`PASSED`, `FAILED`, `UNSUPPORTED`, `NOT_APPLICABLE`) per `id@version`.

## No manual prior build

From a fresh checkout with dependencies installed, `pnpm eval:ci`, `pnpm eval:adapters`, `pnpm eval:baseline:propose`, and `pnpm aao` work without running `pnpm build` first. Each alias runs `pnpm --filter "@aao/framework..." run build` before invoking `dist/cli/main.js`. That builds the framework and every workspace package it depends on, with build output sent to stderr. The CLI therefore never executes stale or missing compiled output. `pnpm --filter @aao/framework smoke:no-build` deletes those `dist/` folders and proves both aliases still pass. `pnpm check` builds once and then calls the compiled CLI directly.

## Exit codes and errors

| Exit | Meaning |
| --- | --- |
| `0` | Success: `VALID`, a compiled plan, gate `PASS` or `WARN`, adapters `PASS`, a proposal printed, or `--help` |
| `1` | Invalid workflow, gate hard failure (`FAIL`), gate error (`GATE ERROR …`, no trustworthy comparison), adapter failure, network attempt, or CLI error |

CLI usage and host errors go to stderr as `ERROR <code>: <message>` with one help hint. There is no stack trace, secret, or raw provider error:

- `AAO_CLI_UNKNOWN_COMMAND`, `AAO_CLI_UNKNOWN_OPTION`, `AAO_CLI_INVALID_OPTION`;
- `AAO_CLI_MISSING_ARGUMENT`, `AAO_CLI_UNEXPECTED_ARGUMENT`;
- `AAO_CLI_UNSUPPORTED_FILE_TYPE`, `AAO_CLI_FILE_NOT_READABLE`, `AAO_CLI_FILE_TOO_LARGE`;
- `AAO_CLI_INTERNAL_ERROR`.

Running with no arguments prints the usage to stderr and exits 1.

## Not provided

- **No arbitrary Workflow file runner** (`aao run <file>`). Execution selects a registered Workflow and an explicitly trusted host.
- **No arbitrary adapter loading** (`aao adapters verify ./module.js`). A third-party adapter is verified through the library API (`@aao/framework/conformance`), which the developer imports explicitly.
- **No publication or deployment.** There is no plugin loading, implicit credential discovery, publishing, or deployment.

## `aao inspect` (Sprint 27, ADR-032)

Read-only, offline: `inspect overview | companies | packs [--company] | workflows | runs [--company --status --limit] | run <run-id> | evals [--company --pack --run] | approvals [<id>]`, each with `--format text|json`. Without a host-supplied source the CLI inspects the bundled offline demonstration evidence. It never executes, approves, or writes.
