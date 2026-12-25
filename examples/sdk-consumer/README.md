# Independent SDK examples

These TypeScript files import only the documented `@aao/framework` API. `pnpm sdk:consumer` copies them into a disposable directory **outside** the repository, installs the packed SDK packages with npm through a loopback registry, compiles with TypeScript, and runs the JavaScript with the Node version in `engines`. `node scripts/sdk-consumer.mjs --pnpm` repeats the proof with pnpm. The repository's `node_modules`, aliases, and source imports are not in either consumer.

## A. Read-only account lookup

Open [read-only.ts](read-only.ts). The steps are:

1. Define governance with an analyst role that grants `read_only`.
2. Register `accounts.lookup@1.0.0` with strict input and output schemas. Its provider is a local fixture returning a display name; it does not contact a CRM.
3. Define a two-node Workflow, prepare it, then execute with a host-supplied principal.
4. Read the canonical `WorkflowExecutionResult` state and status.
5. Run as an outsider and verify `TOOL_AUTHORIZATION_DENIED` with zero extra handler calls.

## B. Human-approved local draft

Open [approved-draft.ts](approved-draft.ts). The Workflow binds the exact `proposal` value at an Approval node before the `write_draft` Tool. The requester and approver are different human principals; the requester also holds the approver role, so the self-approval rule alone refuses them. The example verifies that the handler has not run while waiting, self-approval is refused with `APPROVAL_SELF_APPROVAL_FORBIDDEN`, a pending Approval cannot be continued, the Approval record names requester, approver and time, a decided Approval cannot be decided again, an authorized approver enables continuation, and a rejected proposal never reaches the handler. The result is an **in-memory local draft**; `externalSystemUpdated` is false. Without `durability`, Framework Approvals are in process and do not survive a restart; `pnpm proof:durable-framework` proves the persisted path from the same packed archives.

## C. Case Workspace and editable Outbox

Open [case-outbox.ts](case-outbox.ts). A deterministic step writes two files for the reviewer and one exact proposal. The example then verifies that another Run cannot read those files, that the Outbox shows the old value of each field the policy names, that a locked field cannot be edited, and that only the edited and approved payload is written, once. The target is an in-memory list. See [ADR-054](../../docs/decisions/ADR-054-case-workspace-and-outbox-contract.md).

## CLI fixture

[workflow.json](workflow.json) is the same read-only graph in a file. The harness invokes installed `aao workflow validate workflow.json` and `aao workflow compile workflow.json`, both outside the monorepo.
It also runs installed `aao eval adapters` from the external consumer.

[public-api.mjs](public-api.mjs) checks the packed root value exports against the supported snapshot and imports the conformance subpath.
[api-contract.ts](api-contract.ts) compiles all documented value exports plus representative public types from the packed declarations.

The automated consumer qualification reports its measured elapsed time in milliseconds. This is a machine run, not a measured first-time human onboarding duration. The under-ten-minute onboarding target remains unverified until a user study.
