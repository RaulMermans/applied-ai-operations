# ADR-048: Edited approvals

Status: accepted. Amended by [ADR-054](ADR-054-case-workspace-and-outbox-contract.md): a field can name where its old value is (`currentPath`).

## Context

An Approval binds one exact subject by fingerprint, and the external gate executes only a Tool input that matches it. A reviewer who saw one wrong field could only reject the Run. Sprint 41 needs "edit and approve" without loosening that binding.

## Decision

- **The policy is static.** `editPolicy` on the Approval Node lists editable scalar fields, their allowed values, and an optional condition on the subject. It is part of the plan fingerprint and is copied into the pending record. A field that is not listed is locked.
- **The engine builds the approved subject.** Callers send field changes, not a payload. The engine verifies the original subject against the request fingerprint, applies the changes, and fingerprints the result. A locked field therefore cannot differ.
- **One atomic decision.** The proposed subject, approved subject, approved fingerprint, and required reason are stored in the Approval record by the existing `pending` compare-and-set. There is no approved record with a missing payload.
- **Eligibility is unchanged and comes first.** Self-approval and role checks run before the edit is examined.
- **The draft loses its authority.** For an edited approval the external gate matches only the approved fingerprint. Continuation re-verifies both fingerprints and the policy, then replaces the subject in the boundary that leaves the wait.
- **Audit commits, it does not copy.** `approval.resolved` gains an optional `decisionDigest` over the reason and edit.

## Consequences

- All additions are optional. Existing records, Workflows, and Audit streams keep their meaning.
- An older SDK build refuses to read an edited record, because the record schema is strict. It fails closed.
- A record of an edited approval contains business payload. Checkpoints in the same store already did.
- Only existing scalar fields can be edited. Adding or removing structure needs a new request.

## Alternatives rejected

- Two Approval Nodes: the original draft would be recorded as approved, and the requester would have to resume between decisions.
- Substituting the payload inside the Tool: the gate would approve one action and execute another.
- A separate edit file beside the record: a crash could separate the decision from its payload.

## Scope

This ADR covers edited approvals only. The Case Workspace and Outbox remain a prototype in the account-qualification example, the control plane, and Studio. They have no core contract until the Sprint 42 pilot supplies evidence.

## Amendment (Sprint 45): lists and text

A second Workflow needs to correct labels and a comment. A field in `editPolicy` is now one of three kinds:

| Kind | Declared with | A new value must |
| --- | --- | --- |
| Choice | `allowedValues` (unchanged, no `type`) | be another value of the set |
| `string_list` | `allowedValues`, `maxItems` | hold different items, all of the set, none twice |
| `text` | `format`, `maxLength` (at most 4,000) | be different, not blank, and free of control and text-direction characters |

- Existing policies keep their exact form, so their plan fingerprints do not change.
- A stored value of another type than the policy names is locked.
- `format: markdown` is a label. AAO shows the source and never renders it.
- The decision digest already covers the whole approved payload, so it needs no change.
- An older SDK build refuses a policy or record with the new kinds.

"Only existing scalar fields can be edited" above now reads: only existing fields of these three kinds. This amendment gives the Workspace and Outbox no core contract.
