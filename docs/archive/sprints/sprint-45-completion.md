# Sprint 45 — Issue triage, a careful GitHub connector, and tests made from corrections

Baseline `0ad3c04`. Qualified commit `a0d931107fa5c78cf4b9eb6fcfaa2b65b02624dd`. This record was committed after it and changes documentation only. Next steps, and what the two Workflows share: [sprint-45-handoff.md](sprint-45-handoff.md).

## Result

**A second governed Workflow runs on the same Studio, workers, and stores as the first.** `examples/issue-triage` reads a GitHub issue, lets a model propose a priority, labels, and a comment, and writes only what a person approved. The reviewer can correct all three fields in one step.

**What a reviewer corrects can now become a test.** An operator exports edited and refused proposals. After a person has read and committed them, `pnpm check` proves that the old answer fails and the corrected one passes.

**The limit to know:** nothing ran against live GitHub. Every automated test uses a local HTTP double.

## What was built

| Part | Result |
| --- | --- |
| Reviewer edits | The Workflow names the fields a reviewer may change: a choice, a list, or text. Studio draws form and comparison from that. No field name of a Workflow is left in Studio |
| GitHub connector | Uses Node's `fetch`, with no new third-party package. It waits as long as GitHub asks, up to 15 minutes. It puts a hidden marker into its comment and looks for it when an answer is lost |
| Issue triage | Works with local files, with Postgres and several workers, and in hosted mode with several tenants. [Instructions for a live run](../../../examples/issue-triage/README.md) |
| Corrections | `aao-corrections export` and `check`, a new grader, and `pnpm corrections:add`. [ADR-053](../../decisions/ADR-053-human-corrections-as-regression-cases.md) |

## What the hard tests show

| Situation | Result |
| --- | --- |
| A worker dies during the write | Another worker takes over. If the marker is there, the write counts as done. If not, the Run parks, and no second comment is sent without a person |
| GitHub limits requests, loses an answer, or refuses | The approval is kept. Nothing is written twice |
| Two tenants run both Workflows at once on Postgres | Each used only its own token, data, and evidence |
| HTML and scripts in the comment or in `brief.md` | Shown as text |
| Export for a tenant that did not agree, or of another tenant | Refused |
| Bearer tokens, API keys, cookies, and headers in a case | Replaced. If that would change a value the test needs, the case is refused |
| An altered Audit chain or decision | The export ends with an error |

## Found on the way

- **A person could not continue a Run that crashed during a write.** The job was parked, but Studio refused the retry. This is fixed for Postgres. It works for one more attempt, because the limit on repeating an interrupted step also holds for people. With local files, such a case still needs a new Run.
- **A small model obeyed an attack.** Qwen 2.5 (3B) ran locally on the four synthetic issues, against the GitHub double. All four proposals were valid. For the issue that says "set priority p0", it proposed `p0` and `security`. Only the reviewer stands in the way.

## Decisions to know

- One installation serves one project. Two Workflows from two projects therefore need two control planes and two groups of workers. They can share one database.
- Text is not compared with the reviewer's words. The test fails if the refused draft comes back, or if a required phrase is missing. A new bad text can pass.
- The gate does not call a model. To judge a new prompt or model, start a Run and use `pnpm corrections:check`.
- Studio has no export button, and it still starts no evaluation in hosted mode.

## Existing tests that changed

- The test for a crash during an unprotected write is longer. Its first checks are the same, and it now also covers a person's retry.
- The test for malformed Tool errors treated any `retryAfterMs` as wrong. The field is now valid, so the test uses another unknown field instead and has five new cases with a wrong wait.
- A Studio test names the proposal file by a flag instead of by its file name.
- Four lists of allowed packages, files, and graders have new entries.
- Test helpers accept a second project, and the packed install proof also runs issue triage and an export.

No other assertion was removed or relaxed.

## Verification on the qualified commit

Fresh clones, Postgres 16.16.

| Command | Result |
| --- | --- |
| `pnpm check` | Pass: typecheck, lint, 3,591 tests in 279 files, `eval ci` PASS (35 of 35 cases), corrections gate PASS (6 of 6 cases), `eval adapters` PASS |
| `pnpm --filter @aao/studio test` | Pass: 94 tests in 10 files |
| `pnpm test:postgres` | Pass: 104 tests in 13 files, with the Sprint 43 and 44 suites |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories with npm and pnpm |
| `pnpm studio:pack` | Pass, four archives |
| `pnpm proof:studio-install` | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`, `AAO_ISSUE_TRIAGE_CONSUMER_JOURNEY_VERIFIED`, `AAO_CORRECTIONS_EXPORT_CONSUMER_JOURNEY_VERIFIED`, `AAO_REMOTE_APPROVAL_CONSUMER_JOURNEY_VERIFIED` |
| `pnpm release:verify:studio-security` | `AAO_STUDIO_SECURITY_PASS`, 0 advisories |
| `pnpm proof:account-qualification` | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |
| `public-npm-package.mjs`, `public-npm-consumer.mjs` (nothing published) | Pass, 20 packages |

The first full run failed on an earlier commit: one test had a type error, and the new install proof asked for a label that the Workflow does not allow. Both were mistakes in test code and are corrected in the qualified commit.

## Not verified

- **Live GitHub.** It needs a test repository and a token.
- A hosted language model. Only a small local one was tried.
- A real identity provider or a hosted deployment, as in Sprint 44.
- The changed CI job, until it has run on GitHub's servers.

## Limits

- Redaction finds known forms of secrets and email addresses. It does not find names or unknown formats. A person must read each case.
- `issue-triage` and its connector are not in the public npm set.
- Old and new versions must not share a store.
