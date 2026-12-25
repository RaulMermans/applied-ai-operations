# Public API inventory (Local V1)

Three imports are supported: `@aao/framework`, `@aao/framework/project`, and `@aao/framework/conformance`. All other packages are installed with them, but their exports can change without notice.

The `@aao/framework/project` subpath holds the versioned `ProjectManifestSchema`, static `inspectProject`, `projectFile` path validation, and reusable project/workflow metadata types. The root `@aao/framework` API version remains 1. CLI rendering does not define a separate project contract. See [ADR-038](../decisions/ADR-038-project-host-and-execution-cli.md).

Supported consumer entry points. Adding or removing a root export is a deliberate, snapshot-tested change.

The package qualification compiles the documented API from the **packed** `@aao/framework` declarations in an independent npm consumer. See [SDK distribution](../release/sdk-distribution.md).

## `@aao/framework`

Value exports (API version `AAO_FRAMEWORK_API_VERSION = 1`):

`AAOFrameworkError`, `AAO_ADAPTER_CONTRACT_VERSION`, `AAO_FRAMEWORK_API_VERSION`, `AdapterContractError`, `checkAdapterCompatibility`, `createAAO`, `createFileDurabilityStore`, `defineAdapterManifest`, `defineAgent`, `defineCaseWorkspace`, `defineEval`, `defineGovernance`, `defineModelAdapter`, `defineModelPolicy`, `defineTool`, `defineWorkflow`, `describeOutbox`.

**Case Workspace and Outbox** ([ADR-054](../decisions/ADR-054-case-workspace-and-outbox-contract.md)):

| Export | Purpose |
| --- | --- |
| `defineCaseWorkspace({ artifacts })` | Names the files of a case. `write(run, contents)` returns the state patch for a deterministic step, and `read(run, name)` returns one file. Both return `{ ok: true, value }` or `{ ok: false, code }` and refuse the files of another run. |
| `describeOutbox(record, subject)` | Turns an Approval record and its subject into one `OutboxItem`: status, fields with their current, proposed, and approved values, changes, and reason. It reads only. |
| `external.conditionalWrite` on a Tool | States that the target refuses a repeated write, so an interrupted write may be tried again. Leave it out if you are not sure. |

Types: `CaseWorkspaceDefinition`, `CaseWorkspaceRun`, `CaseWorkspaceResult`, `CaseWorkspaceRefusal`, `OutboxItem`, `OutboxField`, `ApprovalEditableField`, `ApprovalFieldChange`.

Subpath `@aao/framework/conformance`: adapter conformance verification.

CLI (`aao`): `init`, `doctor`, `studio`, `workflow list|validate|compile`, `run` / `resume` / `cancel` with an explicitly selected trusted host, `runs list|inspect`, `approvals list|inspect|approve|reject`, `eval ci|adapters|baseline propose`, `adapters matrix`, and `inspect …`. A bare Workflow file remains inert and cannot be run as code. Durable CLI commands require `durability.store` in `aao.project.json`. Approval decisions use `host.attestedPrincipal`; there is no `--approve-all` or principal flag.

Optional durability: `createAAO({ durability: { store: createFileDurabilityStore({ root }) } })`. `createDurableRuntimeHost` is not a public Framework export. Inspection types `DurableRunInspection` and `DurableApprovalInspection` are the Studio-ready contracts. The type `DurableBackend` describes a shared backend with a job queue, such as `@aao/durability-postgres` ([ADR-051](../decisions/ADR-051-durable-multi-worker-runtime.md)). A host passes its `store`, `trace`, and `audit` to `createAAO`.

**Host responsibilities:** `principalForRun` (or a company-host `trustedIdentity`), Tool handlers, optional model adapters/bindings/policies/agents/deterministic executors, optional Trace/Audit ports.

**Supported node kinds through `createAAO`:** `tool`, `approval`, `model`, `agent`, `deterministic`, `final_output`. `evaluator` nodes are refused at preparation.

**Supported Tool permission classes that can execute:** `read_only`, `write_draft`. `external_side_effect` executes only when `createAAO({ durability, externalExecution: { enabled: true, tools } })` lists that Tool and `executeTool` has a bound human Approval of the exact action. `destructive` and `sensitive_data` fail closed. See [governed external execution](../architecture/governed-external-execution.md).

Optional `externalExecution` does not replace Governance or the Approval Engine. Inspection type `ExternalActionInspection` is included on durable Run inspect when a governed external action exists.

`createAAO()` is not an authentication system. Hardened actor tokens and persistent Run bindings exist on `createCompanyAAO({ trustedIdentity })` in the company-portability proof, not on every Framework app.

## `@aao/adapters`

Vendor-free adapter envelope: contract version, kinds (`model`, `tool_provider`, `agent_runtime`), capability catalog, `AdapterManifest`, compatibility check, conformance vocabulary. Concrete adapters are not exported here.

## `@aao/toolbox`

`defineToolbox`, `coreToolbox` (`aao.core@1.0.0`), catalog helpers, `selectToolboxTools`. Metadata is not authority. Six `read_only` Tools: `text.normalize`, `text.chunk`, `records.dedupe`, `records.project`, `records.sort`, `records.count_by`.

## `@aao/capability-packs`

`defineCapabilityPack`, `createCapabilityPackCatalog`, `validatePackCompatibility`, `validateCompanyPackSelection`, and the three canonical packs:

- `aao.company-research@1.0.0`
- `aao.document-intelligence@1.0.0`
- `aao.operational-request@1.0.0`

Pack metadata cannot grant permission or skip Authorization.

## Failure behavior

Preparation failures throw `AAOFrameworkError`. Execution failures are canonical `WorkflowExecutionResult` values (`TOOL_AUTHORIZATION_DENIED`, `APPROVAL_REJECTED`, `RUNTIME_PREFLIGHT_FAILED`, …). Missing inspection evidence is `UNKNOWN` / `NOT_VERIFIED` / `UNAVAILABLE`, never inferred success.
