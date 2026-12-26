# Sprint 47 — Store guard, soak suite, security pass, and 1.0.0-rc.1

Baseline `4620303`. Qualified commit `c79e818adb56ef9568c8e0d2b50622b67038b515`. This record got its results after it, and changes documentation only.

## Result

**`1.0.0-rc.1` is prepared. It is not published, and nothing was deployed.** Seven checks need a person, an account, or a real system, and all seven are open: [GA checklist](ga-shakeout-checklist.md). No workflow, connector, or permission was added.

**AAO refuses a store of another version**, before it changes anything. Every existing store needs one [upgrade step](v1.0.0-rc.1.md#upgrade-from-010-alpha9).

**Six defects were found and fixed**, five by the soak suite and one while reading the code after it. Two of them could leave a decision waiting without a message.

## What was built

| Part | Result |
| --- | --- |
| [ADR-055](../decisions/ADR-055-store-version.md) | A version guard for file stores and Postgres, and `aao store upgrade` |
| [Soak suite](../testing/security-regressions.md#all-of-it-at-once) | `pnpm test:soak`, with a short run in CI |
| [Threat model](../security/local-v1-threat-model.md) | Now covers Sprints 40 to 47 |
| Public demo | `pnpm smoke:hosted-demo` starts it with the command and the environment of the `Dockerfile`: no database, no sign-in, no way to write |
| Release | Version, npm tag `rc`, a workflow with a [token path and a path without a token](public-npm.md), [release notes](v1.0.0-rc.1.md) |

## Defects found and fixed

| Defect | Effect | Now |
| --- | --- | --- |
| A database connection lost inside a transaction was not handled | The whole process ended | The operation fails and the process goes on |
| An upgrade counted a rejected Run as unfinished | The upgrade waited for nothing | It counts as decided |
| One link that could not be sent ended the round for all others | Reviewers got no link, without a message | Each request fails alone |
| All tenants shared one round of sending, which read every old Run | A slow webhook of one tenant delayed the others | One round for each tenant, and only waiting Runs are read |
| Deciding, continuing, and sending loaded every Approval of the tenant | All three would stop above 10,000 Approvals. Found by reading the code after the soak, not by it | Each loads only what it needs |
| A read during a lost connection answered "empty" or "invalid evidence" | A reviewer could think that nothing waits | 503, "try again in a moment" |

### The 20-minute run

On commit `5abbc28`, with seed 47 and one restart of Postgres in the middle. It passed with 0 violations.

| What | Count |
| --- | --- |
| Runs, for three tenants and both workflows | 2,969 |
| Completed | 2,148 |
| Rejected, nothing written | 737 |
| Stopped for a person, with a recorded reason | 84 |
| Attempts to decide or read without the right, all refused | 13,314 |
| Workers killed, workers stopped in an orderly way | 384 and 84 |
| Times that all database connections were cut | 38 |
| Audit events checked | 20,177 |
| Connections and leases left at the end | 0 |

Of the 84, 63 had been started with an API key, which cannot ask for another attempt. The other 21 are Runs whose worker died in the middle of a step ([known limits](v1.0.0-rc.1.md#known-limits)). The memory of both control planes stayed below 303 MB. It grew by less than 25 MB in the last three quarters of the run. That is no proof for days of use.

One Run stopped with the reason `TOOL_PERMISSION_UNSUPPORTED`, which is misleading. From the code: when the database is away at the moment AAO looks up its authority for a write, it refuses, sends nothing, and gives this reason. A retry finished the Run. This was not changed.

**Five long runs before it failed.** Two showed the missing links. One started no new worker after the Postgres restart, and one timed out for a reason that its message did not show; it is probably the same. The fifth reported 54 problems. These came from the suite: it read a Run before its job, and it did not expect some safe stops. Its checks were corrected, and one was made stricter: a retry that a person asks for must finish the Run.

## Verification on the qualified commit

Fresh clones, Postgres 16.

| Command | Result |
| --- | --- |
| `pnpm check` | Pass: typecheck, lint, 0 broken links in 218 files, 3,638 tests in 287 files, `eval ci`, the corrections gate, and `eval adapters` |
| `pnpm --filter @aao/studio test` | Pass: 94 tests in 10 files |
| `pnpm test:postgres` | Pass: 121 tests in 15 files |
| `pnpm test:soak` | Pass: 84 Runs in 39 seconds, 0 violations |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories |
| `pnpm studio:pack` | Pass |
| `pnpm proof:studio-install` | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`, and the issue triage, corrections, and remote approval journeys |
| `pnpm release:verify:studio-security` | `AAO_STUDIO_SECURITY_PASS`, 0 advisories |
| `pnpm proof:account-qualification` | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |
| `pnpm proof:quickstart` | `QUICKSTART_OK` in 11.9 s, from packed `1.0.0-rc.1` archives |
| `pnpm smoke:hosted-demo` | `HOSTED_DEMO_SMOKE_OK` |
| `public-npm-package.mjs`, `public-npm-consumer.mjs` (nothing published) | `AAO_PUBLIC_NPM_CONSUMER_READY`, 20 packages |
| `public-npm-publish.mjs --preflight --trusted` (only reads the registry) | Refused, as intended: the packages do not exist on npm yet |

## Not verified

- npm publication, with or without a token, and which tag npm sets for a first version.
- A real identity provider, live GitHub, and a developer outside the project.
- EspoCRM with a real model. That passed once, in Sprint 42.
- The built container image, because this environment has no Docker, and the public address of the demo.
- The new CI jobs, until they have run on GitHub's servers.

The known limits are in the [release notes](v1.0.0-rc.1.md#known-limits).
