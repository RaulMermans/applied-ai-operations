# ADR-049: Governed resume and external retry

Status: accepted (Sprint 42). For the Postgres backend only, [ADR-051](ADR-051-durable-multi-worker-runtime.md) changes this: workers retry transient failures and recover crashed Runs without a person.

## Context

After an Approval was approved, a person had to resume the Run by hand. If the approved write then failed, for example with HTTP 429, the Run ended as `FAILED`. The only way forward was a new Run and a new Approval of the same change. Neither step recorded which channel a decision came through or who resumed the Run.

## Decision

**Auto-resume is Workflow policy.** An Approval Node may set `autoResumeOnApproval: true`. The default is off. The setting is part of the plan fingerprint, so a reviewer, a model, or a request can never choose it. `resume(runId, { trigger: "approval" })` is refused unless the policy is on and the Approval is approved. It only continues a waiting Run. It never recovers a Run that a crash left `RUNNING`, and it never retries a failure.

**The decision commits first.** Approving and resuming are two steps. A failed or missing resume never changes the Approval. If the process stops between them, the Run is approved and waiting, and the requester resumes it by hand. Nothing is written on startup.

**Three facts are recorded separately.** `approval.resolved` holds the approver and the `channel`. `run.resumed` holds the resumer, the trigger, the approver, and the channel. For an automatic resume the actor is the service `aao.auto-resume`. It holds no authority: the Run still acts as its requester, and current Governance is checked again before it continues.

**A `FAILED` Run may be reopened at one place only.** `resume(runId, { trigger: "retry" })` reopens the Run at its failed governed external write, under the same Approval and the same approved payload. This is the only exception to terminal status. It is a separate function, not a new entry in the Run transition table.

| Last recorded result | Retry |
| --- | --- |
| Never sent, or refused by the provider (`429`, `400`, unavailable before the write) | Allowed |
| Refused because the target changed | Refused. Start a new Run |
| Unknown (timeout, `5xx` during the write) | The Tool's read-only `reconcile` check decides |
| `reconcile` proves the write landed | Confirmed without writing |
| `reconcile` proves it did not land | Allowed |
| `reconcile` missing, failed, or not conclusive | Refused |

The Approval must still be approved, and both people must still hold their authority. Retries are bounded at 5. No automatic process retries a write.

**A crash during the write stays blocked.** The operation has no recorded outcome, so the Run stays `RUNNING` and recovery refuses it (`DURABILITY_UNSAFE_REPLAY`), as before.

## Consequences

- The failed attempt stays in its checkpoint and in the operation ledger. The new boundary records `reopened`.
- A trace may hold more than one `run.failed`. `run.reopened` supersedes the earlier one. Readers use `currentTerminalEvent`.
- New optional fields appear in Approval records, checkpoints, Audit, and Trace. An older AAO version refuses records that use them.
- Every external attempt now starts without the previous outcome. Before this change, a crash during a second attempt could have been read as "refused".
- Exactly-once is still not claimed. A provider needs a write precondition for the retry to be safe against a late write. EspoCRM has one (`X-Version-Number`).

## Alternatives rejected

- Resuming inside `approve()`: it would run the requester's work with the reviewer's host.
- A separate retry store or queue: the operation ledger and external-action journal already hold the facts.
- Retrying unknown outcomes automatically.
