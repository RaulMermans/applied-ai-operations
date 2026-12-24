# Sprint 41 handoff

Record: [sprint-41-completion.md](sprint-41-completion.md). Nothing here authorizes a publish, tag or deployment.

## Release and packaging impact

- **Version is unchanged at `0.1.0-alpha.9`, but contents are not.** The SDK archives for `contracts`, `approval`, `runtime`, `tool-runtime` and `framework` changed, as did the optional `control-plane` and `studio` archives. Bump the version before any publish. The steps are in [sprint-40-handoff.md](sprint-40-handoff.md).
- **Old readers fail closed.** An SDK without this change refuses to read an edited Approval record. Do not run mixed versions on one durability root.
- **`AAOApprovals` has a new required method, `approveWithEdits`.** Code that calls AAO is unaffected. Code that implements this interface itself, such as a wrapper or a test double, no longer typechecks until it adds the method or asks for less with `Pick<AAOApprovals, "get">`. One example here needed that.
- **Workflow `account-qualification` is now `1.1.0`.** A Run waiting on `1.0.0` cannot resume. Cancel it and start again.
- **The hosted demo needs a redeploy** to show the sample workspace. Nothing was deployed.

## Sprint 42: remote approvals (Slack or email)

Nothing below is implemented.

| Where | What to do |
| --- | --- |
| `apps/control-plane/src/studio/operations.ts`, `resolveApproval` | Reuse this as the only decision path. A remote channel must reach it, not `approveWithEdits` directly, so stale checks and the writer lock still apply |
| `apps/control-plane/src/studio/routes.ts`, `mutate("review", ...)` | A webhook has no browser session or CSRF token. Give it its own route with signature, timestamp and replay checks. Do not relax `mutate` |
| `apps/control-plane/src/studio/session.ts`, `StudioBoundIdentity` | Map a verified Slack or email identity to an AAO principal and a reviewer host here. Never take the principal from the message |
| `apps/control-plane/src/studio/case-workspace.ts`, `projectOutbox` | Build the message from this. Send ids, the change and a link. Artifact text is untrusted and may hold business data |
| `requestFingerprint` on the Approval | Carry it in the message and send it back as `expectedFingerprint`, so an old message cannot decide a changed proposal |
| `packages/approval/src/index.ts`, `resolve` | Already decides once. A second click or a race with Studio is refused. The channel must report that, not retry |
| `apps/control-plane/src/studio/hosted-demo.ts` | The hosted demo must keep registering no write route, webhooks included |

Start with approve and reject. Link to Studio for edits: a chat message cannot show the evidence and the diff well enough.

**Decide first:** resume stays with the requester. After a remote approval someone still has to resume the Run, or Sprint 42 must add a governed automatic resume.

## Sprint 42: live external pilot

| Where | What to do |
| --- | --- |
| `examples/account-qualification/src/host.ts` | Live mode already needs the full EspoCRM and model settings and an allowlist of record ids. It has not been verified against a live system |
| `examples/account-qualification/src/workflow.ts`, `editPolicy` | Check the four account types against the pilot's own CRM before the first Run |
| `examples/account-qualification/src/workspace.ts` | Agree what business data may be kept. Artifacts live as long as the Run's checkpoints, and there is no retention or deletion |
| `.writer.lock` in the durability root | One writer at a time. Two hosts on one root still fail closed |

Measure in the pilot: how many decisions are edits, which fields reviewers wanted but could not edit, whether they open the artifacts, and time to decision. Use that to decide whether Workspace and Outbox earn a core contract. If reviewers never open `findings.json` or `proposed-crm-update.json`, remove them from the default view.

## Sprint 45: evaluation from corrections

`exportCorrection` in `case-workspace.ts` returns one case per verified edit or rejection. It needs a consent and redaction step before use: the payload and the reason can hold business data. It is not connected to `evals/`.
