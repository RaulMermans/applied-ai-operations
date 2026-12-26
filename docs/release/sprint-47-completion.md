# Sprint 47 — Store guard, soak suite, security pass, and 1.0.0-rc.1

> Draft. The final results are not in yet.

Baseline `4620303`. Qualified commit not set yet. This record got its results after it, and changes documentation only.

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

**Pending:** the result of the 20-minute soak run.

## Verification on the qualified commit

Fresh clones, Postgres 16.

**Pending:** the final checks have not run yet.

## Not verified

- npm publication, with or without a token, and which tag npm sets for a first version.
- A real identity provider, live GitHub, and a developer outside the project.
- EspoCRM with a real model. That passed once, in Sprint 42.
- The built container image, because this environment has no Docker, and the public address of the demo.
- The new CI jobs, until they have run on GitHub's servers.

The known limits are in the [release notes](v1.0.0-rc.1.md#known-limits).
