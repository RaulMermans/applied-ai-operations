# Sprint 33 — Durable Framework and persistent Approvals

Status: **complete for the product gate**. SDK candidate `0.1.0-alpha.6`. This does not publish the SDK.

Qualifying source: `e520e0384c0937e8490ad60b7c4d9bd1d5333000` on `sprint-33-durable-framework`. Not pushed.

## 1. What developers can now do

An external developer can pass `createAAO({ durability: { store: createFileDurabilityStore({ root }) } })` and run a governed Workflow that waits for Approval, exits the process, receives an eligible reviewer's decision in a new process, and resumes without duplicating a committed local draft. In-memory `createAAO()` remains supported. The CLI lists persisted Runs and Approvals without importing host code. Resume and approve require `--host` plus `--trust-host`.

## 2. Public SDK usage

```ts
import { createAAO, createFileDurabilityStore } from "@aao/framework";

const app = createAAO({
  governance,
  principalForRun,
  tools,
  durability: { store: createFileDurabilityStore({ root: "./.aao/state" }) },
});

const workflow = app.prepareWorkflow(definition);
await workflow.execute({ runId: "run-001", initialState });
await workflow.resume("run-001");
```

`createDurableRuntimeHost` is not a Framework export. `app.runs.inspect` and `app.approvals.list` return Studio-ready records.

## 3. CLI sequence

```text
aao run account-update --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals list --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
```

## 4. Three-process proof

`pnpm proof:durable-framework` installed `@aao/framework@0.1.0-alpha.6` outside the monorepo.

- Process A: `WAITING_FOR_APPROVAL`, durable `true`, requester `demo.analyst`.
- Process B: `approved` by `demo.manager`.
- Process C: `COMPLETED`; simulated drafts file had **one** draft (`invocations: 1`).
- Duplicate resume: `COMPLETED`, same `toolExecutionId`.
- Inspection: checkpoint sequence 5, requester `demo.analyst`, host-bindings fingerprint present.

## 5. Identity and governance

Run manifest records original requester and host-bindings fingerprint. Resume refuses a different principal, a changed plan, revoked requester authority, and a modified Approval subject. Reviewer eligibility, self-approval, and current Governance remain the Approval Engine's. CLI flags cannot mint principals.

## 6. Recovery and duplicate execution

Terminal resume returns the persisted outcome. Duplicate `runId` is `DURABLE_RUN_ALREADY_EXISTS`. Ambiguous unsafe operations still fail closed in `@aao/durability`. No exactly-once claim.

## 7. Storage and concurrency

Local file store only. Exclusive writer lock `<root>/.writer.lock` (OS pid). Live foreign pid → `DURABILITY_CONCURRENT_WRITER`. Same pid may re-enter. Not a distributed lock. Enumeration is bounded (10_000).

## 8. SDK and security

18-package Framework closure includes `@aao/durability`. ADR-040 / Zod 4.6.7 unchanged.

| Gate | Result |
| --- | --- |
| `pnpm check` (inside Local V1) | PASS |
| `pnpm --filter @aao/durability smoke` | `SPRINT_14_DURABLE_EXECUTION_SMOKE_OK` |
| `pnpm proof:security-hardening` | 77/77 |
| `pnpm proof:document-intelligence` | PASS |
| `pnpm release:verify:local-v1` | `LOCAL_V1_READY` |
| `pnpm release:verify:sdk` | 11/11 `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm proof:developer-experience` | PASS (npm and pnpm) |
| `pnpm proof:durable-framework` | three-process installed proof PASS |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`; npm and pnpm 0 advisories |

One-machine overhead on the small approval+draft workflow: in-memory **17 ms**, durable **38 ms**. Observation only; not a target.

## 9. Architecture

[ADR-041](../../decisions/ADR-041-framework-durability-composition.md): compose existing durability; do not duplicate it. Durable `PreparedWorkflow.planFingerprint` is the host recovery fingerprint.

## 10. Remaining blockers

- Public npm publication is not authorized.
- External side effects remain unsupported.
- Multi-host writers are refused, not coordinated.
- Studio is not implemented.

## 11. Source identity

Branch: `sprint-33-durable-framework`. Worktree after this docs commit is not the packed SHA. Packed/qualified SHA: `e520e0384c0937e8490ad60b7c4d9bd1d5333000`.

Local commits: durability lock and ownership, Framework/CLI, example proof, docs, plan-fingerprint alignment, smoke export snapshot, this record.

## 12. Sprint 34

Governed external side-effect execution, still without pretending exactly-once IO. Studio can consume `DurableRunInspection` without a new persistence model.

## Markers

Verified on `e520e03`:

`SPRINT_33_DURABLE_FRAMEWORK_COMPLETE`

`AAO_PERSISTENT_APPROVALS_VERIFIED`

`AAO_CROSS_PROCESS_RESUME_VERIFIED`

`AAO_DURABLE_SDK_CONSUMER_VERIFIED`

`SDK_SECURITY_PASS`
