# Sprint 43 — Durable multi-worker runtime

Baseline `8872047`. Qualified commit `cda5f3ddd1b65b26002fb54c0e73f7e5b73ea936`. This record was committed after it and changes documentation only. Next steps: [sprint-43-handoff.md](sprint-43-handoff.md). Design: [ADR-051](../../decisions/ADR-051-durable-multi-worker-runtime.md).

## Result

**AAO can now run on Postgres with several workers, and an approved Run can no longer get stranded.** The approval, its Audit record, and the job that resumes the Run are one transaction. If a worker dies, another continues from the last saved step.

Local use has not changed. Without a database, AAO uses files and one process, as before.

**The limit to know:** AAO does not promise "exactly once" for every external system. Postgres cannot recall a request that already left. EspoCRM refuses a late second write, because it checks the record version. For a system without such a check or an idempotency key, AAO parks an unclear write and a person decides.

## The five scenarios

All ran against a real Postgres 16.16, with real worker processes that were killed or frozen by the operating system. The CRM was a local HTTP server that behaves like EspoCRM, not a live EspoCRM.

| Scenario | What the test shows |
| --- | --- |
| Crash between approval and resume | A decision from Studio or a remote link is kept with no worker running. The next worker applies it once |
| Crash in the middle of the write | The write landed but the answer was lost: the next worker reads the record and does not write again. A frozen worker that wakes up can store nothing. A request that arrives late is refused by the CRM's version check |
| Several workers at once | Many Runs with simultaneous decisions: one write each, a complete Audit chain, no deadlock |
| Restart of everything while a Run waits | An edited approval resumes with exactly the edited payload |
| 429, 503, and 400 | 429 and 503 are retried with growing delays under the same approval, up to the limit. 400 parks at once, keeps the approved payload, and a person can retry it |

Further tests cover a clean stop on SIGTERM, a target with no version check, simultaneous claims, fencing, rollback of a decision whose Audit record fails, and migrations.

## What works now

- **`aao-worker`** claims jobs, renews its lease, retries, and stops cleanly. It serves `/livez` and `/readyz`. See its [settings](../../../apps/worker/README.md).
- **`aao-postgres migrate`** creates and upgrades the schema. Nothing else changes it.
- **Studio** shows queued, running, and parked work on Overview, and the worker, attempt, and next retry on a Run.
- **`pnpm stack:local`** starts Postgres, Studio, and two workers with one command. A Run was started, approved, and completed through it, starting from an empty database. Studio was checked in a browser with no console errors.

## Rules that changed, on Postgres only

You approved these with the plan.

| Before | Now |
| --- | --- |
| No automatic retry (ADR-049) | Workers retry 429, 503, timeouts, and unclear results. At most five per write, shared with retries by hand |
| A failed Audit write did not stop the work (ADR-021) | The decision or checkpoint fails with it |
| Studio ran the work itself | Studio queues it, and only workers run it |

## Existing tests that changed

Exact-name lists gained the new entries: Audit event types, one public type (`DurableBackend`), and the worker as a user of the Framework. The test that kept Postgres drivers out of all AAO packages now allows `pg` in `@aao/durability-postgres` and still fails for any other package. That test comes from ADR-036, which now names the exception. No other assertion was removed or relaxed.

## Verification on the qualified commit

| Command | Result |
| --- | --- |
| `pnpm check` (fresh clone, no database) | Pass: typecheck, lint, 3,393 tests in 267 files, `eval ci` PASS, `eval adapters` PASS |
| `pnpm test:postgres` (fresh clone, Postgres 16.16) | Pass: 40 tests in 6 files, all five scenarios |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories with npm and pnpm |
| `pnpm sdk:pack`, `pnpm studio:pack` (fresh clone) | Pass. Studio now packs four archives |
| `pnpm proof:studio-install` (fresh clone) | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`, `AAO_REMOTE_APPROVAL_CONSUMER_JOURNEY_VERIFIED` |
| `pnpm release:verify:studio-security` (fresh clone) | `AAO_STUDIO_SECURITY_PASS`, 0 advisories, now with the worker, the Postgres package, and `pg` |
| `pnpm proof:account-qualification` (fresh clone) | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |
| `public-npm-package.mjs`, `public-npm-consumer.mjs` (nothing published) | `AAO_PUBLIC_NPM_CONSUMER_READY`, 20 packages |

On earlier commits of this sprint: `pnpm stack:local` through Docker Compose, and the 24 store and queue tests, on the pinned `postgres:16.10` image that CI uses. The installed `aao-postgres` and `aao-worker` commands also started and stopped cleanly from packed archives.

## Not verified

- Workers on different machines, a managed Postgres, or a database failover.
- This runtime against a live EspoCRM. The live pilot of Sprint 42 used the file store and was not repeated.
- Load beyond the contention test, and Postgres versions other than 16.
- The new CI job on GitHub's servers, until the branch runs there.

## Limits

- After an unclear result, the read shows that the change is there, not who made it.
- A remote approval request can be sent twice if the control plane dies at the wrong moment. Only one decision counts.
- There is one control plane per project. Running several was not designed or tested.
- `tenant_id` exists on every table and isolates nothing yet.
- Nothing deletes finished jobs, Trace, or Audit. The tables grow.
- Runs in files are not imported. Let them finish before you switch a project.
- Nothing was published, tagged, or deployed. The version is still `0.1.0-alpha.9`.
