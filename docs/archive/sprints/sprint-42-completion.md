# Sprint 42 — Remote approvals, governed auto-resume, and the live pilot

Baseline `5381b5e`. Qualified commit `d3bff7cbca1b7779db20647cd8ad27534ae802f4`. This record was committed after it and changes documentation only. Next steps: [sprint-42-handoff.md](sprint-42-handoff.md).

## Phase 1 Hard Gate verdict

**Passed technically. Two checks still need you.** A real model, a real EspoCRM, a signed remote approval, and an automatic resume ran end to end from one command, with every check passing. Nobody except the implementer has used it, and it has not run on your machine.

| Question | Answer |
| --- | --- |
| Does the agent leave a readable case? | Yes. Brief, findings, and proposal, from a live model |
| Can a reviewer decide remotely under the same rules? | Yes. Both paths call the same function. A link proves possession, not identity |
| Is automatic resume safe? | Yes, within one process on one host. It is off unless the Workflow turns it on |
| Does it work against real systems? | Yes, in a Linux container: EspoCRM 10.1.10 and a 3-billion-parameter Qwen 2.5 model on Ollama |

**Should Workspace and Outbox become a core contract? Not yet.** Only one Workflow uses them. The Outbox is a view of the Approval, the external action, and Audit, which are already core. Making it a second record would create two sources of truth. Write that ADR when a second Workflow, with other artifacts and another target system, needs the same shape. The parts that did need core rules are there: edited approvals ([ADR-048](../../decisions/ADR-048-edited-approvals.md)) and governed resume ([ADR-049](../../decisions/ADR-049-governed-resume-and-retry.md)).

## What was verified, and how

| Evidence | What it covers |
| --- | --- |
| **Live, in this sprint** | `pnpm pilot:live` on the qualified commit: 18 of 18 checks. EspoCRM's record version went up by exactly one. A colleague's edit was not overwritten. A real browser approved through the page with `--human` on an earlier commit: 14 of 14 |
| **Local HTTP doubles, in CI** | EspoCRM 400, 429, 503 with and without a write, and dropped connections. Model output that is not JSON, breaks the schema, or never arrives. Forged, altered, expired, replayed, and stale links. Self-approval. Concurrent callbacks |
| **Packed archives, fixture CRM** | `proof:studio-install` now also covers the signed request, forged and replayed links, and automatic resume, from installed packages only |
| **Not verified** | Your machine. A real Slack workspace. A phone through a tunnel. A larger model. An independent reviewer. A redeployed hosted demo. npm publication |

## What works now

- **Remote approval.** A waiting Approval sends one request to one webhook, in signed JSON or Slack format. The link opens a page that shows the case and waits for a button press. See [ADR-050](../../decisions/ADR-050-remote-approvals.md).
- **Automatic resume.** `account-qualification-auto-resume` continues after approval in Studio or by link. `account-qualification` still waits for the requester. Audit, Trace, and Studio name the approver, the channel, and the resumer separately.
- **A failed CRM write keeps its approval.** The requester sees why it failed and can retry the same approved payload. If the first result is unknown, AAO reads the record first and writes only if the change is not there. If it cannot tell, it refuses. There is no automatic retry, and at most five by hand.
- **Studio.** Findings are rows. The repeated proposal file is a collapsed "Raw payload". The Run and Approval pages show the remote request, channel, resume, and retries.

## Defects found and fixed

| Defect | Effect before |
| --- | --- |
| Requester and reviewer hosts each remembered their own place in the Audit chain | The first event after a decision by the other host was dropped without a visible error. In practice that was the CRM write's access record |
| The EspoCRM adapter did not send the record version as EspoCRM expects | EspoCRM's own protection against overwriting a newer change did not apply |
| The model was not told that `type` is the value under review | A small model abstained in about half the tries, and the pilot failed once on three abstentions |
| "Update" to the value already in the record counted as a change | A reviewer could be asked to approve a write that changes nothing |

## Existing tests that changed

Three lists of exact names gained the new entries: Audit event types, public type exports, and the source files allowed in the Tool Runtime. The hosted-demo test gained checks. No assertion was removed or relaxed.

## Verification on the qualified commit

| Command | Result |
| --- | --- |
| `pnpm check` (fresh clone) | Pass: typecheck, lint, 3,351 tests in 263 files, `eval ci` PASS, `eval adapters` PASS |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | Pass, 0 advisories with npm and pnpm |
| `pnpm sdk:pack`, `pnpm studio:pack` (fresh clone) | Pass |
| `pnpm proof:studio-install` (fresh clone) | `AAO_REMOTE_APPROVAL_CONSUMER_JOURNEY_VERIFIED`, `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED` |
| `pnpm release:verify:studio-security` (fresh clone) | Pass, 0 advisories |
| `pnpm proof:account-qualification` (fresh clone) | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |
| `pnpm pilot:live` steps, on the built commit | `AAO_LIVE_PILOT_PASSED`, 18 of 18 (live EspoCRM and model) |

`proof:account-qualification` still prints `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`. That line is about its own fixture run.

## Limits

- **A link is a bearer secret.** Whoever holds it can decide as the reviewer until it is used or expires. Send it only to a channel private to that reviewer. OIDC sign-in is the real fix.
- One reviewer per project, one process per durability root.
- If AAO stops between approval and resume, the Run waits as "Approved, not resumed" and the requester resumes it. Nothing picks it up automatically.
- After an unknown result, the read-back proves the value and record version, not who wrote them. If someone else made the same change in between, AAO reports it as applied.
- The listener has no rate limit. A public proxy in front of it should have one.
- Refused forged links are not written to Audit, so that a stranger cannot grow it.
- Small models vary. With the final prompt, five pilot runs got ten of ten proposals right at the first try. While that prompt was being written, the same model was unreliable on contradictory evidence, though AAO blocked every wrong change it proposed. This is one model and a small sample.
