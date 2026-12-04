# ADR-041: Framework durability composition

Status: accepted

## Context

Sprint 14 put durable checkpoints, write-ahead operations, recovery, and a filesystem Approval repository in `@aao/durability`. Sprint 19 put the public developer surface on `@aao/framework`. Until Sprint 33, a host that wanted persistent Approvals had to compose those packages by hand. The CLI ended an approval wait in-process. That blocked the product requirement: a governed business operation must survive the process that started it, without a second Runtime.

## Decision

- **Durability is an optional `createAAO` host configuration**, not a second façade. `createAAO({ durability: { store } })` uses `createDurableRuntimeHost` and the store's Approval repository. Omitting it keeps the existing in-memory Runtime, Approval engine, and `continue(execution)` path.
- **One Runtime loop and one recovery planner.** The Framework does not serialize return values, invent checkpoints, or reimplement recovery. `PreparedWorkflow.execute` / `resume` / durable `continue` call the existing durable host. `continue(execution)` in durable mode resumes by `execution.run.runId` from persisted truth, never from a caller-supplied snapshot.
- **Public store factory, private host.** `@aao/framework` re-exports `createFileDurabilityStore` and inspection types. It does not export `createDurableRuntimeHost`. Consumers do not construct checkpoints, recovery directives, or mutable snapshots.
- **Immutable Run ownership is recorded on the existing Run manifest.** Optional `requester` and `hostBindingsFingerprint` fields are written at create time. Resume rebinds the current host principal and capability fingerprint; a mismatch is `DURABLE_RUN_OWNER_MISMATCH` or `DURABILITY_HOST_BINDINGS_MISMATCH`. Credentials are never stored. Current Governance still revalidates requester and reviewer on continuation.
- **CLI inspection is static; decisions require a trusted host.** `aao runs` and `aao approvals list|inspect` open the file store read-only from `aao.project.json` `durability.store`. `aao approvals approve|reject`, `aao resume`, and `aao cancel` require `--host` matching `host.entry` or optional `host.reviewEntry` plus `--trust-host`. The attested principal comes from the host, never from flags.
- **Cross-process writer safety is a filesystem exclusive lock**, not an in-process mutex. Sprint 34 uses `<root>/.writer.lock/` (directory + `owner.json`). A live or unreadable foreign pid is `DURABILITY_CONCURRENT_WRITER`. Only `ESRCH` is treated as a dead owner. Stale takeover renames to a token-keyed grave and leaves it in place. Same-pid re-entry is allowed. This is single-host, single-writer protection, not a distributed lock. See [ADR-042](ADR-042-governed-external-execution.md).
- **Studio consumes inspection functions, not CLI stdout.** `inspectDurableRun`, `listDurableRuns`, `inspectApprovalRecord`, and `listDurableApprovals` are the reusable contracts. Sprint 33 does not implement Studio.

## Consequences

- `@aao/durability` enters the Framework SDK closure. The synchronized prerelease becomes `0.1.0-alpha.6`.
- In-memory `approvals.list()` stays empty; listing is a durable inspection API.
- External side effects, multi-host writers, and exactly-once execution remain out of scope.

## Alternatives rejected

- Serializing Framework results as persistence: not Runtime truth.
- A second checkpoint engine in the Framework: duplicates ADR-019.
- Implicit durability from `aao.project.json` without `createAAO({ durability })`: would hide the host boundary.
- In-process mutex presented as CLI safety: separate CLI processes would race.
