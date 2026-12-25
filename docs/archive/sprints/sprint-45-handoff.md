# Sprint 45 handoff

Record: [sprint-45-completion.md](sprint-45-completion.md). Decisions: [ADR-048](../../decisions/ADR-048-edited-approvals.md), [ADR-051](../../decisions/ADR-051-durable-multi-worker-runtime.md) (both amended), [ADR-053](../../decisions/ADR-053-human-corrections-as-regression-cases.md) (new). Nothing here authorizes a publish, tag, or deployment.

## Upgrade an existing installation

Stop every control plane and worker, then start the new version. Do not let old and new versions share a store. A failed write can now record how long the provider asked to wait, and an old version does not know that field. There is no new database migration.

## 2-Workflow Contract Synthesis

Two Workflows now run on the same Studio, worker, and stores: `account-qualification` changes one field of a CRM record, and `issue-triage` changes a priority, labels, and a comment on a GitHub issue. This section says what they share. **No core ADR was written**, as the brief asked.

### Ready for a core contract

Studio and the worker already use these without knowing the Workflow.

| Primitive | What both Workflows do | Evidence |
| --- | --- | --- |
| Workspace envelope | State key `workspace` holds `{ schemaVersion: 1, runId, artifacts }`. An artifact is `{ schemaVersion: 1, name, contentType, content }`. Limits: 32 KiB each, 96 KiB together | The two `src/workspace.ts` files have 57 lines each. They differ only in the name of the proposal file and in one comment |
| Workspace refusals | Six codes, among them `WORKSPACE_CROSS_RUN_REFUSED`. A write is all or nothing | Same code, tested in both examples |
| Outbox item | The Approval holds the exact proposal. Status, changes, reason, reviewer, and Audit proof are derived from it, never stored twice | One reader for both: `apps/control-plane/src/studio/case-workspace.ts` |
| Field rules | The Workflow's edit policy names each editable field and its type: choice, list, or text. Studio draws the form and the comparison from it | Studio contains no field name of either Workflow |
| Proof of a write | A Tool reports applied, not applied, or unknown. The host reads the target before it repeats anything | Both connectors, with crash and lost-answer tests |
| Correction case | One export, one grader, and one gate for both | `evals/corrections` |

### Stays with each Workflow

| Part | Account qualification | Issue triage |
| --- | --- | --- |
| How a write is proven | Version number of the record | Hidden marker in the comment, because GitHub has no idempotency key for comments |
| Unclear write | Safe to repeat if the version did not change | Parks until a person checks |
| What makes a proposal stale | Another record version | The issue was closed, or its title or text changed |
| Fields, allowed values, artifact names | One choice | One choice, one list, one text |
| Evidence, prompts, and live settings | CRM record | Issue, labels, similar issues |

### Settle these before the ADR

They are the places where the two Workflows showed that the shared contract is only a habit.

1. **Old values have no declared place.** Studio finds them because both examples use `previous.<field>`. The contract should say it.
2. **The duplicate check has the wrong name.** The host treats any `providerPreconditions` as protection against a second write. For a comment that is not true, so issue triage must leave the field empty and keep its digest in the arguments. A Tool should state its protection directly.
3. **A resource ID has a narrow alphabet.** It refuses names that GitHub allows, such as ones that begin with `_` or end in `-`. A proposal with such a name never reaches the Outbox, and Studio does not say why.
4. **A crash during a write is a state without a name.** The Run stays `RUNNING` while its job is parked. A person can continue it with Postgres. With local files, they need a new Run.
5. **Two words for one status.** The Run list says `WAITING`, the durable record says `WAITING_FOR_APPROVAL`.
6. **The artifact set is a constant in each example.** A core version needs it as a parameter. The proposal file is the only one that Studio recognises, by its content.

## Sprint 46

### 1. Core Workspace and Outbox ADR

- Move `workspace.ts` into one package, with the artifact names as a parameter, and delete both copies. Existing Runs must stay readable: keep `schemaVersion: 1`.
- Decide points 1 to 4 above in the ADR. Points 5 and 6 can be part of the code change.
- Keep connectors, field rules, and freshness checks out of core.
- `src/backend.ts` is also the same in both examples except for one line. The start of `src/host.ts` repeats too. Move them only if it makes a third Workflow shorter.
- Done when both examples pass their present tests without a local copy.

### 2. Public docs split

- Separate what a user of AAO reads from sprint records and handoffs, which are history.
- The root README should lead to three pages: quickstart, build a Workflow, install for a team.
- Move, do not rewrite. Check every link in CI.

### 3. Five-minute quickstart

- Start from an empty folder with the packed or published packages, without a clone.
- Use issue triage in fixture mode: start a Run, edit three fields, approve, and see the result.
- Time it on a clean machine, and record the time and the steps where a new person stopped. Today nobody outside the project has tried it.
- `examples/issue-triage` is not in the public npm set, and neither is its connector. Decide whether they ship or whether a template replaces them.

## Before live use

- **Run issue triage once on a real test repository** with `pnpm triage:live`. The steps are in the [example](../../../examples/issue-triage/README.md). This needs a repository and a token from you.
- Use a stronger model than the 3B one, or expect to correct most drafts. Keep the human approval in either case: that model obeyed an instruction hidden in an issue.
- Ask each tenant before you set `correctionsExport`.

The open items of the [Sprint 44 handoff](sprint-44-handoff.md) still apply, except the second Workflow and the learning from edits.
