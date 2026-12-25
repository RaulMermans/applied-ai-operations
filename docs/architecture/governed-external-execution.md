# Governed external execution

Sprint 34 enables a narrowly scoped `external_side_effect` Tool to mutate a separate system through the existing Tool Runtime, Authorization, Approval Engine, and Durable Runtime Host. Models may propose; they never authorize. See [ADR-042](../decisions/ADR-042-governed-external-execution.md).

## Host admission

External execution is off unless the trusted host sets both durability and an explicit Tool list:

```ts
const app = createAAO({
  governance,
  principalForRun,
  tools: [updateAccountTool],
  durability: { store: createFileDurabilityStore({ root: "./.aao/state" }) },
  externalExecution: { enabled: true, tools: [{ id: "crm.update_account_status", version: "1.0.0" }] },
});
```

A global `enabled: true` is not enough. Each Tool must be registered, declare `permissionClasses: ["external_side_effect"]` only (no `destructive` / `sensitive_data` mix), and include trusted `external` metadata (`operation`, `targetSystem`, `providerIdempotency: "supported" | "none"`). Provider idempotency is never inferred.

In-memory `createAAO()` still refuses these Tools at the support gate.

## Action contract

The Tool input is a `GovernedExternalActionProposal`: Tool ref, operation, target system/resource, exact arguments, optional provider preconditions, and explicit provider idempotency. The durable `ExternalActionRecord` adds run/workflow identity, original requester, required permissions, approval id and fingerprint, operation identity (`toolExecutionId`), intent status, invocation state, and outcome.

Outcomes are distinct: `not_attempted`, `provider_rejected`, `confirmed` (with read-back evidence), `unknown`, `effect_unconfirmed`. An HTTP timeout is `unknown`, not a retryable ordinary failure.

## Execution path

```text
host enablement + eligible Tool + durability
        ↓
authorize(requester) on current Governance
        ↓
canonical input schema = the proposal
        ↓
Approval fingerprint matches this proposal (probe run revisions; nodeId is the approval node).
The Approval is bound to one toolExecutionId; a second Tool node cannot reuse it.
        ↓
persist intent (ExternalActionRecord)
        ↓
persist invocation state `called` before the handler
        ↓
handler (at most once) with optional providerIdempotencyKey
        ↓
read-back / handler result with explicit `verified: true` evidence → persist outcome
```

Denied, incomplete, or rebound cases never invoke the handler.

## Recovery

- Confirmed persisted evidence is reused; the handler is not called again. Confirmation requires the handler's own `verified: true` object; the host never invents it.
- Unknown / unconfirmed outcomes, and invoked-without-confirmation journal failures, refuse automatic re-execution (`TOOL_EXTERNAL_RECOVERY_BLOCKED`). A person can ask for one bounded retry: AAO sends the same approved payload only if the first attempt was not sent, was refused, or is shown by a read not to have applied ([ADR-049](../decisions/ADR-049-governed-resume-and-retry.md)).
- Duplicate `aao resume` of a completed Run returns the terminal checkpoint without a second mutation.
- The reference CRM honors a stable idempotency key so a crash after commit and before local persistence can still read the same operation. That is provider-specific, not a generic transaction coordinator.

## Single-writer boundary

The file store claims `<root>/.writer.lock/` with exclusive `mkdir`. Stale locks rename to `.writer.lock.stale-<owner-token>` and keep that grave. Permission errors do not imply a dead owner. Concurrent local writers receive `DURABILITY_CONCURRENT_WRITER`. Multi-host coordination is not provided.

## Inspection

`aao runs inspect` / `app.runs.inspect` may include `externalActions[]`: proposal identity, approval binding, intent, provider invocation, confirmed evidence or unresolved failure reason. That is the Studio input. There is no frontend-owned execution model.

## Guarantees this sprint does not make

- Exactly-once delivery to an arbitrary provider.
- Production CRM/ERP integration, real customer data, or public endpoints.
- Destructive or sensitive-data execution.
- Autonomous or automatic human approval.
- Distributed locking or multi-host workers.

## Automatic retry and recovery (Sprint 43)

Only on the Postgres backend, a worker may retry a write after 429, 503, a timeout, or an unclear result. It uses the same proof and the same Approval as a retry by hand, and both share one limit of five. After an unclear result it repeats the write only if the target can be read, the change is not there, and the target has a version check or idempotency key. Otherwise the job is parked for a person. See [ADR-051](../decisions/ADR-051-durable-multi-worker-runtime.md).
