# Sprint 33 — Durable Framework and persistent Approvals

Status: **implementation complete; qualification evidence is recorded below after gates**. SDK candidate `0.1.0-alpha.6`. This does not publish the SDK.

## 1. What developers can now do

An external developer can pass `createAAO({ durability: { store: createFileDurabilityStore({ root }) } })` and run a governed Workflow that waits for Approval, exits the process, receives an eligible reviewer's decision in a new process, and resumes without duplicating a committed local draft. In-memory `createAAO()` remains supported. The CLI lists persisted Runs and Approvals without importing host code, and resume/approve require `--host` plus `--trust-host`.

## 2. Public SDK usage

```ts
import { createAAO, createFileDurabilityStore, defineGovernance, defineTool, defineWorkflow } from "@aao/framework";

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

`createDurableRuntimeHost` is not a Framework export. `app.runs.inspect` / `app.approvals.list` return Studio-ready records.

## 3. CLI sequence

See [durable account-update proof](../proofs/durable-account-update.md) and [CLI](../framework/cli.md).

## 4. Three-process proof

`pnpm proof:durable-framework` after `pnpm sdk:pack` on a clean worktree. Markers from that harness, when it passes: `AAO_PERSISTENT_APPROVALS_VERIFIED`, `AAO_CROSS_PROCESS_RESUME_VERIFIED`, `AAO_DURABLE_SDK_CONSUMER_VERIFIED`.

## 5. Identity and governance

Run manifest records original requester and host-bindings fingerprint. Resume refuses a different principal, a changed plan, revoked requester authority, and a modified Approval subject. Reviewer eligibility, self-approval, and current Governance remain the Approval Engine's. CLI flags cannot mint principals.

## 6. Recovery and duplicate execution

Terminal resume returns the persisted outcome. Duplicate `runId` is `DURABLE_RUN_ALREADY_EXISTS`. Ambiguous unsafe operations still fail closed in `@aao/durability` recovery. No exactly-once claim.

## 7. Storage and concurrency

Local file store only. Exclusive writer lock `<root>/.writer.lock` (OS pid). Live foreign pid → `DURABILITY_CONCURRENT_WRITER`. Same pid may re-enter. Not a distributed lock. Enumeration is bounded (10_000).

## 8. SDK and security

Candidate `0.1.0-alpha.6` includes `@aao/durability` in the Framework graph (18 packages). ADR-040 / Zod 4.6.7 is unchanged. Qualification table is filled after gates.

## 9. Architecture

[ADR-041](../decisions/ADR-041-framework-durability-composition.md): compose existing durability; do not duplicate it.

## 10. Remaining blockers

- Public npm publication is not authorized.
- External side effects remain unsupported.
- Multi-host writers are refused, not coordinated.
- Studio is not implemented.

## 11. Source identity

Branch: `sprint-33-durable-framework`. Not pushed. Qualifying commit filled after a clean-tree pack.

## 12. Sprint 34

Governed external side-effect execution, still without pretending exactly-once IO. Studio can consume `DurableRunInspection` without a new persistence model.

## Qualification

Filled after `pnpm check`, Local V1, SDK, developer-experience, durable proof, and security gates.
