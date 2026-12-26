# Sprint 46 — Core Workspace and Outbox, public docs, and a quickstart that is run word for word

Baseline `6d3f032`. Qualified commit `3bc8d589f72c8bdf7263285a995ed4f1b2a0669b`. This record was committed after it and changes documentation only. Next steps and the Sprint 47 checklist: [sprint-46-handoff.md](sprint-46-handoff.md).

## Result

**Case Workspace and Outbox are now one public contract.** Both example Workflows, the control plane, and Studio use it, and the copies are gone. A developer outside this repository can define such a Workflow with exports of `@aao/framework` only. That is tested with packed archives.

**A new developer lands on public documentation.** The README says what AAO does and how to start. Records of past sprints are in the [archive](../README.md).

**The quickstart is executed, not only written.** `pnpm proof:quickstart` takes the commands out of the page and runs them unchanged in an empty folder.

**The limit to know:** no person outside the project has tried the quickstart. The times below are machine times.

## What was built

| Part | Result |
| --- | --- |
| [ADR-054](../../decisions/ADR-054-case-workspace-and-outbox-contract.md) | `defineCaseWorkspace` and `describeOutbox`, two new root exports. Only what was the same in both Workflows moved to core. All six open points of Sprint 45 are settled |
| Starter | `aao init --template outbox` creates a support-ticket project with three editable fields. No model, network, or account. The old starter stays the default |
| SDK consumer | [case-outbox.ts](../../../examples/sdk-consumer/case-outbox.ts), compiled and run from packed archives with npm and pnpm |
| Documentation | An [entry page](../../README.md), a page of [concepts](../../guides/concepts.md), and corrected quickstart, API, CLI, and Local V1 pages. 72 files moved to the archive, and only their links changed |
| Link check | `pnpm docs:links`, part of `pnpm check`. It covers files, images, and headings. It found four broken links that were already there |
| CI | The SDK workflow now also runs the quickstart |

`project-source.ts` and `operations.ts` were not restructured. They use the shared contract and lost no function.

## Quickstart

Measured on the qualified commit, with packed archives. The clone and the first build are not included.

| Part of the page | Machine time |
| --- | --- |
| Create the project, install twice, build | 12.2 s |
| Open Studio and start a Run | 1.1 s |
| Restart Studio, correct three fields, approve | 0.9 s |
| See what was written | 0.6 s |
| Total | 14.7 s |

The proof also checks that the requester cannot approve, that nothing is written before the approval, and that the approval survives a restart of Studio. It makes the browser steps through Studio's HTTP API. The same steps were done once in a real browser, on an earlier build, and the ticket then held the three corrected values.

Friction that was fixed: the old README began with a release download that does not exist, a generated project could not show an approval in Studio, and one guide said that approvals never survive a restart.

Friction that remains: the packages must be built from source, and they are installed twice. Both end with the first npm publication.

## Behaviour that changed

- The Run list says `WAITING_FOR_APPROVAL` instead of `WAITING`.
- Preconditions in a proposal no longer allow a worker to repeat an unclear write by itself. The Tool must declare `conditionalWrite`. EspoCRM does, and GitHub does not.
- A target may use any name of visible ASCII characters without spaces.
- The example Workflows have new versions. Finish waiting Runs before the upgrade.

## Existing tests that changed

- Tests that expected `WAITING` for a Run expect `WAITING_FOR_APPROVAL`.
- The snapshot of public exports and the list in the framework smoke test have the two new names.
- Tests of the two examples import the Workspace from the framework, and expect the new Workflow versions.
- The test for an unprotected write, and the Studio test for a parked Run, also check the name of that condition.
- The redaction code moved to `@aao/evaluation`. Its test imports it from there, and the list of allowed files has the new entry.

No other assertion was removed or relaxed.

## Verification on the qualified commit

Fresh clones, Postgres 16.

| Command | Result |
| --- | --- |
| `pnpm check` | Pass: typecheck, lint, 0 broken links in 214 files, 3,627 tests in 284 files, `eval ci` PASS (35 of 35 cases), corrections gate PASS (6 of 6 cases), `eval adapters` PASS |
| `pnpm --filter @aao/studio test` | Pass: 94 tests in 10 files |
| `pnpm test:postgres` | Pass: 106 tests in 13 files, with the suites of Sprints 43 to 45 |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories |
| `pnpm studio:pack` | Pass, four archives |
| `pnpm proof:studio-install` | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`, `AAO_ISSUE_TRIAGE_CONSUMER_JOURNEY_VERIFIED`, `AAO_CORRECTIONS_EXPORT_CONSUMER_JOURNEY_VERIFIED`, `AAO_REMOTE_APPROVAL_CONSUMER_JOURNEY_VERIFIED` |
| `pnpm release:verify:studio-security` | `AAO_STUDIO_SECURITY_PASS`, 0 advisories |
| `pnpm proof:account-qualification` | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |
| `pnpm proof:quickstart` | `QUICKSTART_OK` |
| `public-npm-package.mjs`, `public-npm-consumer.mjs` (nothing published) | `AAO_PUBLIC_NPM_CONSUMER_READY`, 20 packages |

Two earlier full runs failed. A test allows write calls in one CLI file only, and the text of the new starter was in another file, so it moved. A smoke test had its own list of public exports without the two new names, so the list was extended. Both runs were repeated from the start.

## Not verified

- A person outside the project following the quickstart.
- Live GitHub, a real identity provider, and a hosted deployment. The EspoCRM pilot passed once, in Sprint 42, and was not repeated.
- The new CI step, until it has run on GitHub's servers.
- Publication. Nothing was published, deployed, or tagged, and the version is still `0.1.0-alpha.9`.
