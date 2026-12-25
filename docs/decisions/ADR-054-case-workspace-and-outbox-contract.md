# ADR-054: Case Workspace and Outbox contract

Status: accepted (Sprint 46). Amends [ADR-048](ADR-048-edited-approvals.md), [ADR-051](ADR-051-durable-multi-worker-runtime.md), and [ADR-053](ADR-053-human-corrections-as-regression-cases.md).

## Context

Two Workflows run on the same Studio, worker, and stores: `account-qualification` corrects one CRM field, and `issue-triage` corrects a priority, a list of labels, and a comment. Each leaves files for its reviewer (the Case Workspace) and holds one exact proposal back until a person decides (the Outbox).

Until now the shared part was a habit. Both examples had the same 57-line `workspace.ts`. The control plane had its own copy of the schema that read those files, and Studio had a third copy of the types. Sprint 45 wrote no ADR on purpose: first two real Workflows, then a contract.

## Decision

**Only what was identical in both Workflows becomes core.** When a part differed, it stays with the Workflow.

| Part of the contract | Home |
| --- | --- |
| Workspace envelope, artifact schema, limits, refusal codes, `defineCaseWorkspace` | `@aao/contracts` |
| Edit policy, checks of an edit, field differences, decision digest (all since ADR-048), and now the Outbox fields and `describeOutbox` | `@aao/approval` |
| Correction case (ADR-053), and now its redaction | `@aao/evaluation` |
| `defineCaseWorkspace`, `describeOutbox`, and their types for Workflow authors | `@aao/framework`, root export |

**A Workflow declares its files.** `defineCaseWorkspace({ artifacts: ["brief.md", "findings.json"] })` returns `read` and `write`. The set is closed: any other name is refused. The content type follows from the extension, `.md` or `.json`. The limits are fixed in core: 8 files, 32 KiB each, 96 KiB together. A write is all or nothing, and a Run reaches only its own Workspace. `write` returns a state patch, so files commit with the checkpoint of their step.

**The reader uses the same schema and trusts nothing.** The control plane checks every stored file again and withholds what it cannot prove. The step that wrote a file comes from the durable operation ledger, never from the file.

**The Outbox is a view.** `describeOutbox` derives status, changes, editable fields, reason, and reviewer from the Approval record. It stores nothing and decides nothing. Only the Approval Engine decides what may execute, as before.

### The six open points of Sprint 45

1. **Old values.** Each field of an edit policy can name its `currentPath`: where the proposal itself keeps the value that the target has now. Studio shows that value and no longer guesses from names. The Sprint 45 handoff said that both Workflows use `previous.<field>`. That was wrong: account qualification uses `expectedType`, and Studio had a special case for it. A field without `currentPath` shows no old value. The path is for display and is not compared with the target; that stays the job of the connector.
2. **Protection against a second write.** A Tool registration can declare `external.conditionalWrite: true`: the target refuses a write whose `providerPreconditions` no longer hold. A worker repeats an unclear write by itself only if the Tool has provider idempotency, or if it declares `conditionalWrite` and the proposal carries preconditions. Preconditions alone no longer count, because a proposal cannot vouch for its target. A Tool that declares nothing parks, and a person decides. EspoCRM declares it. GitHub does not.
3. **Resource IDs.** `target.resourceId` allows 1 to 256 visible ASCII characters without spaces, because the target system names its records. All other identifiers stay narrow. When a proposal is not valid, Studio names the wrong fields, without their values.
4. **A crash during a write.** The contract names the condition `interrupted_write`. It is derived from the Run (`RUNNING`, with an external action that is not confirmed) and its parked job. It is not a Run status, so no store and no lifecycle rule changes. A Run in a file store has no job record. Nothing proves the crash there, so no condition is claimed, and the operator starts a new Run.
5. **One word for a waiting Run.** `WAITING_FOR_APPROVAL`, everywhere. `WAITING` is a status of a Node.
6. **Names of files.** They are the parameter of `defineCaseWorkspace`. Studio recognises the proposal file by its content, as before.

### What stays outside core

- Prompts, models, and evidence.
- How a target proves a write: record versions in EspoCRM, the hidden marker in a GitHub comment.
- When a proposal is stale.
- How a case is drawn, except for the generic field types.
- Reading corrections from a store, and an operator's decision to export them.
- `src/backend.ts` and `src/host.ts` of the examples. They are alike, but each is a composition root that its project owns.

## Consequences

- **Finish waiting Runs before the upgrade.** `currentPath` changes the plan fingerprint of both example Workflows, and a Run continues only on the plan that it started with. The examples have new Workflow versions: `account-qualification` 1.2.0 and `issue-triage` 1.1.0, with their automatic variants 1.1.0. Stop every control plane and worker, then start the new version. AAO does not check this by itself yet.
- Stored Workspaces stay readable. The envelope is still `schemaVersion: 1`.
- A host that relied on `providerPreconditions` alone for automatic retries must add `conditionalWrite: true` to its Tool. Until then its unclear writes park. That is the safe direction.
- An API client that filters or compares the Run status `WAITING` must use `WAITING_FOR_APPROVAL`.
- An older version refuses a record whose resource ID uses the wider alphabet.
- The GitHub connector still shortens unusual repository names to a hash. It no longer has to, but the name is stored in existing records and changing it gains little.
- No package and no dependency was added. The framework API version stays 1, because both root exports are additions.
