# Sprint 41 — Case Workspace and editable Outbox prototype

Baseline `4059c8f`. Qualified commit `3e9f6dd4337ef8463633743eab9c9c5622ab326c`. This record was committed after it and changes documentation only. Next steps: [sprint-41-handoff.md](sprint-41-handoff.md).

## What works now

In the account qualification workflow, each Run keeps `brief.md`, `findings.json` and `proposed-crm-update.json`. A reviewer opens the Approval in Studio, reads them, and approves the proposal, corrects the account type and approves that, or rejects it with a reason. The CRM receives exactly the approved payload, or nothing.

| Rule | How it is enforced |
| --- | --- |
| Only `arguments.newType` can be edited, to one of four types, and only on an update | `editPolicy` on the Approval Node, part of the plan fingerprint |
| Requester and non-reviewers cannot decide | 403 from the API; the approval engine applies the same check before it reads the edit |
| The draft cannot execute after an edit | The external gate matches the approved fingerprint only |
| A bad edit changes nothing | 422 for a locked field, bad value, unchanged value or missing reason; 400 for malformed JSON; 409 for a stale fingerprint. The Approval stays pending |
| Artifacts belong to one Run | Stored in that Run's checkpointed state. 32 KiB each, 96 KiB per Run, three fixed names |
| Provenance is not self-reported | Node, step, attempt, revision and time come from the durable operation ledger. Content that no recorded step produced is withheld |

## Core changes

The brief allowed one minimal additive hook. The existing Approval binds one exact payload, so an edit was not possible outside core. Five packages changed, 235 lines added and 22 removed, with no change for existing callers: `contracts`, `approval`, `runtime`, `tool-runtime`, `framework`. The reasons are in [ADR-048](../../decisions/ADR-048-edited-approvals.md). Workspace and Outbox have no core contract; they live in the example, the control plane and Studio.

## An existing test changed

`packages/durability/test/dependency-boundary.test.ts` asserted that the Runtime calls `applyStatePatch` exactly once. An edited approval must replace its subject when it leaves the wait, which is a second call. The test now requires one call inside the execution loop, two in total, and that the second is exactly that replacement. The hosted-demo test gained checks. No other existing assertion was changed or removed.

## Defect found and fixed

Studio looked up the durability store once, at startup. In a project with no earlier Run, the store did not exist yet, so Studio never released the writer lock after its first write and answered the next decision with 409. It now looks the store up per use. The new end-to-end suite starts from an empty project and covers this.

The first gate run, on `16f8480`, failed. `AAOApprovals` had gained a method, and the company-portability example passed its narrower wrapper to a verifier typed for the whole interface. The verifier only reads Approvals, so its type now says so. The company wrapper gained no edit route.

## Test coverage

| Brief scenario | Where |
| --- | --- |
| 1 Happy path, 2 edit and approve, 3 forged approval, 4 tampering, 5 reject | `examples/account-qualification/test/outbox.test.ts`, through the real HTTP routes, sessions, hosts and fixture CRM |
| Hostile artifact names, oversize, cross-run | `workspace.test.ts` (write side) and `outbox.test.ts` (read side), sharing one list of hostile names |
| 6 Studio: viewer, XSS, diff preview, failure keeps state | `apps/studio/test/outbox.test.tsx` |
| Hosted demo has no edit route | `apps/control-plane/test/hosted-demo.test.ts` |
| Engine and gate | `packages/framework/test/edited-approval.test.ts` |

`exportCorrection` turns a verified edit or rejection into a deterministic evaluation case, leaving out reviewer identity and artifact content. Nothing calls it yet outside tests; it is groundwork for Sprint 45.

## Verification on the qualified commit

| Command | Result |
| --- | --- |
| `pnpm check` (fresh clone) | Pass: typecheck, lint, 3,263 tests in 260 files, `eval ci` PASS, `eval adapters` PASS |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories with npm and pnpm |
| `pnpm sdk:pack`, `pnpm studio:pack` (fresh clone) | Pass, 18 + 2 archives |
| `pnpm proof:studio-install` (fresh clone) | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED` |
| `pnpm release:verify:studio-security` (fresh clone) | `AAO_STUDIO_SECURITY_PASS`, 0 advisories |
| `pnpm proof:account-qualification` (fresh clone) | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |

A browser check of the built Studio in Chromium, on the last code change to Studio, ran the whole flow with the production `script-src 'self'` policy: start, edit, approve, resume. The fixture CRM held the edited value. The only console errors were the expected 401 before sign-in.

## Clarity or ceremony?

**Editing: clearer.** Before, a reviewer who saw one wrong field could only reject and ask for a new Run. Now the correction, its reason and the exact change are one decision.

**`brief.md`: useful.** It puts the CRM evidence beside the decision. In the fixture case it shows a signed reseller agreement while the model proposed "Partner", which is what a reviewer needs to catch.

**`proposed-crm-update.json`: ceremony.** It repeats the proposal already shown on the same page. It is worth keeping as the unchanged draft after an edit, not as something to read.

**`findings.json`: unproven.** Its content helps, but as raw JSON it is for engineers.

**A cost:** the workspace pushes the decision buttons down the page, and a reason is one more step on every rejection.

This is the implementer's judgement from one scripted case. No independent reviewer has used it.

## Limits

- The audit chain stores a digest of the decision, not a copy. The full diff is in the Approval record. Studio recomputes the digest and reports a mismatch.
- That check is a display check. Changing the approved payload also stops execution, but changing only the stored reason does not.
- The audit chain is hash-linked, not signed. Someone who can rewrite every local file can rewrite it.
- Studio requires a reason to reject. The API accepts a rejection without one, as before.
- The approved set of values is the workflow's policy. It is stricter than the Tool schema.
- Not verified: live EspoCRM, a live model, a redeployed hosted demo, and use by an independent reviewer.
