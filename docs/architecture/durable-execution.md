# Durable execution

Sprint 14 adds `@aao/durability`. With it, a Run can survive process termination and continue from its last durably committed execution boundary. Completed work is not replayed, and an operation whose outcome is unknown is never blindly repeated. The design decision is [ADR-019](../decisions/ADR-019-durable-execution-checkpoints-and-replay.md).

Durability persists and restores Runtime truth; it never redefines it. There is one Runtime and one execution loop. Durability is an explicit host capability, and the in-memory Runtime still works without it.

## Layers

```text
@aao/framework (optional createAAO({ durability }))
     │
     ▼
@aao/durability ──► @aao/runtime, @aao/approval, @aao/workflow-dsl, @aao/contracts
     │
     ├── contracts      RunManifest (+ requester, hostBindingsFingerprint), DurableCheckpoint, DurableOperation, CancellationRecord
     ├── fingerprint    planFingerprint (canonical JSON + SHA-256)
     ├── store          DurabilityStore port (storage-neutral) + bounded listRunIds
     ├── file-store     local filesystem reference store (single host, exclusive directory writer lock, external-action journal)
     ├── recovery       checkpoint → execution; operation ledger → recovery plan
     ├── inspection     inspectDurableRun / listDurableRuns / inspectApprovalRecord / listDurableApprovals
     └── host           createDurableRuntimeHost: execute / resume / getRun / getApproval / requestCancellation
```

`@aao/runtime` exposes only a generic port (`RuntimeOptions.durability`) and `resumeWorkflow`. `@aao/approval` exposes only an `ApprovalRepository` port. Neither imports durability or the filesystem.

## Protocol

```text
        SAFE CHECKPOINT                 persistCheckpoint (sequence N, immutable)
              │
              ▼
      PERSIST OPERATION INTENT          beginAttempt → operation op.s<step>.a<attempt> = STARTED
              │                         (write fails → executor never invoked)
              ▼
           EXECUTE                      one attempt, cloned state, AbortSignal
              │
              ▼
      VALIDATE NODE OUTCOME             Runtime validation + classification
              │
              ▼
      PERSIST ACCEPTED OUTCOME          recordAttemptOutcome → OUTCOME_RECORDED (validated values only)
              │                         (failure + retry allowed → next attempt, same Node execution)
              ▼
       COMMIT RUNTIME STATE             the single commit path: patch once, transition, route
              │
              ▼
       PERSIST CHECKPOINT               sequence N + 1 (COMPLETED / WAITING reported only after this)
```

Checkpoint timing:

- Initial `RUNNING` with the entry Node `READY`. This is created atomically together with the Run manifest.
- After every accepted Node completion (the next Node `READY`).
- At an approval wait (`WAITING_FOR_APPROVAL`).
- At approval resolution.
- At each terminal boundary: `COMPLETED`; `FAILED`, including preflight failure; `CANCELLED`.

No checkpoint ever contains a `RUNNING` Node.

If any durability write fails, the Runtime stops with `DURABILITY_PERSISTENCE_FAILED` and reports the **last durably persisted** boundary with its Run status unchanged. The host adds the store's redacted cause as `details.durabilityCode`.

## Recovery

```text
             RESTART
                │
                ▼
       LOAD DURABLE TRUTH              manifest + full checkpoint chain + operations + cancellation
                │                      (any corruption → DURABILITY_CORRUPT_STATE, nothing executes)
                ▼
       VALIDATE PLAN / STATE           workflow id + version + planFingerprint, execution vs plan
                │                      (mismatch → DURABILITY_PLAN_MISMATCH)
                ▼
        WHAT HAPPENED LAST?
┌────────────────────────────────────────────────────────────────────────┐
│ terminal checkpoint              → return persisted outcome, 0 calls    │
│ waiting checkpoint               → wait, or revalidate + continue       │
│ no operation after checkpoint    → continue (crash windows A, D)        │
│ recorded outcome                 → commit without invoking (window C)   │
│ ambiguous + recovery safe        → one bounded replay, same attempt (B) │
│ ambiguous + unsafe / exhausted   → fail closed, durable truth untouched │
└────────────────────────────────────────────────────────────────────────┘
```

Recovery reconstructs `RuntimeExecutionState` (Run, state, Node statuses, step, history, wait) from the checkpoint. It never creates a new Run. It computes a `NodeRecoveryDirective`: the recorded outcomes of the current `READY` Node's attempts, plus an optional `replayAttempt`. It then calls `resumeWorkflow`. The Reliability Controller replays recorded outcomes through its normal decision:

- A recorded success or wait is returned without invoking the executor.
- Recorded failures continue attempt numbering and the `maxAttempts` budget.
- A replay re-invokes the ambiguous attempt under its original attempt number.

Operations that contradict the checkpoint are corruption. That covers a wrong Node, a wrong state revision, a different Run, attempt gaps, an unfinished operation behind the checkpoint, or a raw payload as outcome.

### Crash windows

| Window | Durable truth at restart | Behavior |
| --- | --- | --- |
| A — before intent | Checkpoint (Node `READY`), no operation | The executor never became eligible; continue normally. |
| B — after intent, before outcome | `STARTED`, no outcome | Ambiguous. Replay once only if recovery-safe; otherwise `DURABILITY_UNSAFE_REPLAY`. |
| C — after outcome, before checkpoint | `OUTCOME_RECORDED` | Commit the recorded outcome through the canonical path; no executor call; then checkpoint. |
| D — after checkpoint | Next checkpoint | Continue from it; nothing behind it re-executes. |

## Recovery safety vs retry safety

| | Retry safety (ADR-018) | Recovery safety (ADR-019) |
| --- | --- | --- |
| Question | Safe to try again after a **known** failure? | Safe to replay after a crash left the outcome **unknown**? |
| Source | `NodeExecutor.retrySafety` | `NodeExecutor.recoverySafety` |
| Default | unsafe | unsafe |
| Bound | `maxAttempts ≤ 3` (policy) | `MAX_RECOVERY_REPLAYS = 1` (hard) |

Built-in recovery safety:

- `final_output`, Model, Agent, and Approval Nodes are safe.
- A Tool Node is safe when the registered Tool is all-`read_only` and declares `retrySafety: "safe"` or `idempotency: "execution_id"`.
- A Tool Node is also safe when the Tool is `read_only`/`write_draft` and declares `idempotency: "execution_id"`.
- Everything else is unsafe.

A `write_draft` Tool is still never retried after a known failure. Unsupported permission classes stay blocked by the Tool Runtime support gate.

## Idempotency

`toolExecutionId` (`tool.<sha256(runId, nodeId)>`) is the logical Tool operation key. It is identical for every retry attempt, every process restart, and every recovery replay. `idempotency: "execution_id"` is the Tool implementation's trusted assertion that it deduplicates on that key. AAO guarantees the key is stable and propagated, and that replay follows these rules. It cannot verify that an implementation or remote provider honors the key. **AAO makes no exactly-once claim.**

The idempotency fixture crashes after a draft was created and before the outcome was durable. It then shows 2 physical handler invocations, 1 logical draft, and 1 unique `toolExecutionId`. The same crash with `idempotency: "none"` fails closed with zero replay calls.

## Approvals

The Approval Engine stores records through an `ApprovalRepository`. In-memory is the default; the durable file repository lives under `<root>/approvals/`.

- Resolution is atomic `pending → terminal` compare-and-set.
- Exact request replay returns the stored record, even when it is already resolved. This makes the Approval Node crash-safe without duplicate approvals.

Before an approved record is consumed after a restart, continuation revalidates four things:

- The plan fingerprint.
- The exact subject fingerprint.
- Whether current Governance still allows the requester the stored permission classes.
- Whether the resolver is still a registered human in a required role.

Old records are evidence, never authority. A `governanceFingerprint` recorded at the wait is inspection evidence only.

## Cancellation

`host.requestCancellation(runId, { requestedBy, reasonCode? })` persists an idempotent request attributed to the host-attested principal (`user`, `service`, or `system`). `reasonCode` is an optional bounded code; free text is refused. The first accepted requester stays on the durable `CancellationRecord`. Pre-Sprint 16 records without attribution remain valid and are never given a fabricated actor. At the next safe boundary the Run becomes `CANCELLED` and a terminal checkpoint is persisted. That boundary is before a Node would begin, or on resume of a waiting Run, whose pending Approval is cancelled too. No Node begins afterward. A durably recorded accepted outcome is still committed first. Cancellation stops future work; it does not reverse history, and it does not interrupt a running attempt.

## Governed resume and reopening

`host.resume(runId, { trigger, resumedBy })` records who continued the Run, separately from who approved it. A `FAILED` Run can be reopened only at its failed external write, at most five times, and only through `admitExternalRetry`. The host checks the Approval again. If the first result is unknown, it first reads the provider. Trace shows `run.reopened`; earlier events stay. See [ADR-049](../decisions/ADR-049-governed-resume-and-retry.md).

## Reference store

```text
<root>/runs/<sha256(runId)>/manifest.json
                           /checkpoints/000000.json …   immutable, contiguous, create-if-absent
                           /operations/s000001-a1.json …
                           /cancellation.json
<root>/approvals/<sha256(approvalId)>.json
```

The reference store has these properties:

- Writes are atomic: validate, temp file in the same directory, fsync, then rename or hard-link, then directory fsync.
- Temp files are never authoritative.
- Every loaded record is schema-validated, and corruption fails closed.
- Paths come from hashed, validated identifiers, and symlinked store directories are refused.
- Errors are redacted to fixed codes.

It is local, single-host, and single-writer: one store instance serializes per-Run mutations, and stale writes are rejected. The file store claims `<root>/.writer.lock/` with exclusive `mkdir` and `owner.json`. Only `ESRCH` counts as a dead owner. Stale takeover uses a token-keyed grave that is left in place. `DURABILITY_CONCURRENT_WRITER` is fail-closed. That is not a distributed lock, lease, or multi-host coordinator. The lock stays in the store after it was released, so that an AAO older than the [store version](../decisions/ADR-055-store-version.md) cannot write.

Sprint 33 composes this store through `createAAO({ durability: { store } })` so SDK and CLI consumers do not assemble the durable host themselves. See [ADR-041](../decisions/ADR-041-framework-durability-composition.md).

## Host API

```ts
const store = createFileDurabilityStore({ root });
const approvals = createApprovalEngine({ governance, clock, repository: store.approvals });
const host = createDurableRuntimeHost({ store, plan, registry, approvals, clock, reliability });

await host.execute({ runId, initialState }); // DURABLE_RUN_ALREADY_EXISTS if runId exists
await host.resume(runId);                    // after any restart
await host.getRun(runId);                    // inspection; never executes
host.getApproval(approvalId);
await host.requestCancellation(runId, { requestedBy: { id: "user.alice", type: "user" } });
```

## Not in scope

Out of scope:

- Destructive operations and sensitive data remain unsupported. Host-gated `external_side_effect` is documented in [governed external execution](governed-external-execution.md).
- Exactly-once execution.
- Distributed, multi-host, or HA storage.
- Queues, schedulers, and worker pools in this package. The Postgres backend adds a queue ([below](#several-workers-sprint-43)).
- Operator tooling for refused ambiguous operations, and compensation.
- Long-term memory.

The two-process smoke (`pnpm --filter @aao/durability smoke`, after `pnpm build`) runs three separate Node processes over one temporary root:

1. The first process runs to a durable wait.
2. The second approves, resumes, and exits inside the Tool after the draft exists.
3. The third replays idempotently and completes. It prints `SPRINT_14_DURABLE_EXECUTION_SMOKE_OK`.

## Trace (Sprint 15)

`DurableRuntimeHostOptions.trace` passes an optional trace port to the Runtime. The host reports what durability already decided:

- `checkpoint.created` after each checkpoint write succeeds (metadata only, never the snapshot);
- `recovery.started` after `planRecovery` has decided;
- `recovery.outcome_reused`, `recovery.replayed`, or `recovery.blocked`, followed by `failure.detected`;
- `recovery.completed` at the first durable checkpoint past the recovery boundary;
- `cancellation.requested`.

The durability ledger remains execution-correctness truth. `planRecovery` reads only the checkpoint chain and the operation ledger, and `DurabilityStore` holds no trace data. Deleting or corrupting the Trace Store leaves recovery unchanged. A trace that shows a Tool completion cannot prevent an ambiguous replay, and a trace that lacks one cannot veto reuse of a recorded outcome. A recovered Run keeps its trace id and continues its trace sequence, and re-entering the same recovery boundary deduplicates. See [trace runtime](trace-runtime.md) and [ADR-020](../decisions/ADR-020-trace-runtime-and-observability-boundary.md).

## Audit (Sprint 16)

`DurableRuntimeHostOptions.audit` is an optional emit-only `AuditPort`. The host records `run.cancellation.requested` at the attributed request (at `requestedAt`). It records `run.cancellation.applied` when the Run actually became `CANCELLED` (at `RunRecord.updatedAt`, attributed to the recorded requester). Recovery never reads Audit: `planRecovery` still reads only the checkpoint chain and operation ledger, `DurabilityStore` holds no Audit data, and corrupting or deleting the Audit store leaves recovery unchanged. See [audit](audit.md).

## Several workers (Sprint 43)

A project can select `@aao/durability-postgres`. The recovery planner and the durable host stay the same. What changes is who may write. A worker holds a lease on one Run, and every write checks that lease in its own transaction. After a crash, another worker claims the job and continues from the last checkpoint. For an external write whose result is unknown, it reads the target first. See [ADR-051](../decisions/ADR-051-durable-multi-worker-runtime.md) and [governed external execution](governed-external-execution.md).
