# ADR-042: Governed external side-effect execution

Status: accepted

## Context

Until Sprint 34, Tool Runtime V1 executed only `read_only` and `write_draft`. `external_side_effect` was a permission class in the model, not an executable class. Sprint 33 made Approvals and Runs durable across processes. The remaining product gap was a real external mutation that still could not confer authority on a model or skip human approval of the exact action.

Sprint 33's PID file lock also had two fail-open risks: unique stale-lock graves allowed a second taker to rename a newly created live lock, and `process.kill(pid, 0)` treated every error (including `EPERM`) as a dead owner.

## Decision

- **Do not extend `SUPPORTED_TOOL_PERMISSION_CLASSES`.** Baseline support remains `read_only` and `write_draft`. `external_side_effect` is admitted only when a trusted host passes `createAAO({ durability, externalExecution: { enabled: true, tools } })` and `executeTool` receives a matching admission. `destructive` and `sensitive_data` stay blocked.
- **One action contract.** `GovernedExternalActionProposal` / `ExternalActionRecord` in `@aao/contracts` bind Tool identity, operation, target, validated arguments, run identity, requester, permissions, approval fingerprint, operation identity, explicit provider idempotency, and outcome. There is no second ToolSpec. Credentials never enter the proposal, fingerprint, state, or logs.
- **Approval binds the exact action.** The Approval Engine fingerprint is unchanged (`runId`, approval `nodeId`, revision, subject). Tool execution matches that fingerprint against the proposal used as Tool input. Changing arguments, Tool, operation, target, or declared preconditions requires a new Approval. Passing an approval node does not authorize an unrelated Tool node.
- **Mandatory gate lives in `executeTool`.** Missing host enablement, missing durable store, ineligible Tool, cancelled Run, unauthorized requester, invalid proposal, missing or mismatched Approval, invalid provider binding, or unresolved prior outcome produces zero handler calls.
- **Intent before invoke; no blind retry.** The host journals a durable external-action record before the handler runs. Provider idempotency keys are passed only when the Tool declared `"supported"`. Confirmed outcomes are reused without a second handler call. `unknown` / `effect_unconfirmed` fail closed (`TOOL_EXTERNAL_RECOVERY_BLOCKED`) instead of repeating the mutation.
- **Single-host writer lock is a directory.** Ownership is `<root>/.writer.lock/owner.json` claimed with exclusive `mkdir`. Stale takeover renames the lock directory to `.writer.lock.stale-<token>` and leaves that grave in place so a concurrent taker cannot steal the new lock. `ESRCH` is the only evidence of a dead pid. `EPERM` and unknown errors fail closed. This is not a distributed lock.
- **Reference provider is a test service.** The Sprint 34 proof mutates a local HTTP account store with synthetic data. It is not a production CRM. Real business providers belong to Sprint 35.

## Consequences

- SDK identity advances to `0.1.0-alpha.7`. Public Framework types add the governed-action contracts and `ExternalActionInspection`.
- Studio can read proposed action, approval binding, intent, invocation state, confirmed outcome, and unresolved recovery from `inspectDurableRun`. Sprint 34 does not implement Studio.
- Exactly-once execution is not claimed. Ambiguous HTTP timeouts remain unresolved until an operator or a later reconcile path.

## Alternatives rejected

- Appending `external_side_effect` to the baseline support array: would execute without host admission.
- A second ToolSpec or approval fingerprint: would desynchronize the exact approved action from the submitted action.
- Automatic approval or model-granted authority.
- Redis / PostgreSQL / distributed leases for single-host exclusion.
- Blind retry of unknown provider outcomes.
