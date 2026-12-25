# ADR-051: Durable multi-worker runtime on Postgres

Status: accepted (Sprint 43). It changes [ADR-021](ADR-021-metrics-and-audit-boundaries.md) and [ADR-049](ADR-049-governed-resume-and-retry.md) for the Postgres backend only. The file store keeps every earlier rule. Amended by [ADR-054](ADR-054-case-workspace-and-outbox-contract.md): a Tool declares `conditionalWrite`; preconditions in a proposal are not enough for an automatic retry.

## Context

With the file store, one process on one host does everything. The request that records an approval also resumes the Run. If that process dies in between, the Run stays "Approved, not resumed" until a person notices. A second process cannot help, because one writer owns the directory.

## Decision

**One optional backend, one database.** `@aao/durability-postgres` stores Run state, checkpoints, the external action journal, Approvals, Audit, Trace, used remote links, and jobs. It implements the existing `DurabilityStore`, `AuditStore`, and `TraceStore` contracts. `@aao/durability` holds the neutral `DurableBackend` contract. Only the new package depends on a driver (`pg`). A project selects it in its host. Without it, nothing changes, and no database is needed.

**A decision and its job commit together.** Approval, Audit record, used remote link, and `resume` job are one transaction. If any part fails, none is stored and the Approval stays pending. A crash cannot leave an approved Run that nobody will resume, because that state cannot be written.

**Studio decides and queues. Workers execute.** Start, resume, and retry return `QUEUED`. A worker loads the requester's host, so it never holds the reviewer's authority. A job names an intent only. What happens next always comes from the stored Run, so a job can be claimed twice without doing anything twice.

**Leases and fencing.** A claim uses `FOR UPDATE SKIP LOCKED`, sets `lease_expires_at` from the database clock, and adds one to `lease_epoch`. At most one job per Run is leased. Heartbeats extend the lease. Every write of a worker runs in a transaction that locks the Run and then checks `(job_id, worker_id, lease_epoch)` and the expiry. A worker that lost its lease can store nothing: no checkpoint, no journal entry, no Audit event, no settlement.

**External writes.** The journal entry "about to call" commits under a valid lease before the provider is called. After a crash, the next worker reads that entry:

| What the journal and the target show | What the worker does |
| --- | --- |
| No entry | Nothing was sent. It runs the write |
| Entry, and the change is there | It confirms the write and sends nothing |
| Entry, the change is not there, and the target has a version check or idempotency key | It sends the same approved payload again |
| Entry, the change is not there, and the target has neither | It parks the job. A person decides |
| The target cannot be read | It tries again later, and parks the job at the limit |

**Retries without a person, in this backend only.** ADR-049 allowed none. Now 429, 503, timeouts, and unclear results are retried with growing delays, under the same proof as a retry by hand and the same Approval. The limit of five per write is shared by both. A final refusal, such as 400, parks the job at once and keeps the approved payload. Audit names the actor `aao.auto-retry`.

**Takeovers are evidence.** Audit and Trace record `run.execution.reclaimed` and `run.reclaimed` with the new worker, the old one, the attempt, and the epoch. Parking is an Audit event too.

**Audit is required here.** With files, a failed Audit write is recorded in the recorder's health and the work continues. In Postgres, evidence joins the transaction of the change it describes. A decision without its Audit record does not commit.

**Migrations are plain SQL.** Numbered files, stored checksums, and an advisory lock. `aao-postgres migrate` is the only thing that changes the schema. Every process refuses to run on another version.

## Why no message broker

A broker cannot commit together with the approval. The gap between "approved" and "message sent" would return, and closing it needs an outbox table in the same database, which is this design plus one more system to run. The work is a few jobs per approval, not a stream. Revisit this if measured load outgrows one Postgres.

## What this does not promise

- **Not exactly once for every provider.** Postgres cannot recall a request that already left. If a worker dies or freezes after sending, the request may arrive late. EspoCRM refuses it, because it checks the record version. A target without such a check could apply it. AAO never repeats a write there by itself, but it cannot stop a late first one.
- A read proves that the change is there, not who made it.
- A request for a remote approval can be sent twice if the control plane dies between sending it and recording that. Only one decision counts.
- The database is trusted. The Audit chain is tamper-evident, not tamper-proof.

## Hooks for Sprint 44

Done since: see [ADR-052](ADR-052-hosted-auth-and-multi-tenancy.md). This section describes the state after Sprint 43.

Every table has `project_id` and `tenant_id`. Queries scope by project. `tenant_id` has a fixed default, and nothing checks it. Row-level isolation, OIDC, and roles are not part of this decision.

## Alternatives rejected

- **Redis, RabbitMQ, Kafka, BullMQ:** see above.
- **Advisory locks as leases:** they end with a connection, so a frozen worker keeps its lock, and they give no fencing number.
- **An ORM:** the locking statements are the design, so they stay visible.
- **Resume in the control plane with a sweeper:** two paths would execute Runs, and the sweeper needs the same leases.
- **Import of file-based Runs:** a Run finishes on the store where it started.

## Amendment: a person can continue an interrupted write (Sprint 45)

A crash during a write leaves the Run `RUNNING`. If the target cannot refuse a second copy and the change is not there, the job is parked for a person. Until Sprint 45, Studio accepted a retry only for a `FAILED` Run, so nobody could continue such a Run. Now the requester can. The same proof as for every retry applies first, the retry is an Audit event, and it counts for one attempt: if that worker stops too, the job is parked again, and the requester has to start a new Run. This needs a store that proves the lease. With local files, a Run that was interrupted during a write still has to be started anew.

## Amendment: the provider's own delay (Sprint 45)

A Tool that reports a retryable failure can add `retryAfterMs`, for example from `Retry-After`. AAO stores it with the refused outcome. The worker then waits at least that long, or its own backoff if that is longer. If the provider asks for more than 15 minutes, the worker parks the job, so that a person sees it instead of a silent pause.

The field is optional, and stored outcomes from before it stay valid. But a version without it cannot read an outcome that has it. Stop every process of the old version before you start the new one on the same store.
