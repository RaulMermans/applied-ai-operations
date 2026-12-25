# Sprint 34 — Governed external side-effect execution

Status: **complete for the product gate**. SDK candidate `0.1.0-alpha.7`. This does not publish the SDK.

Qualifying source: `505c0fde5370841d0703e65531dc359588b4adbd` on `sprint-34-governed-external-execution`. Not pushed.

## 1. What developers can now do

An external developer can register a Tool with `permissionClasses: ["external_side_effect"]`, list it in `createAAO({ durability, externalExecution: { enabled: true, tools } })`, and have a Workflow mutate a **separate** HTTP system only after an eligible human Approves the exact proposal. In-memory apps and unlisted Tools still fail closed. Models never authorize.

```ts
const app = createAAO({
  governance,
  principalForRun,
  tools: [updateAccountTool],
  durability: { store: createFileDurabilityStore({ root: "./.aao/state" }) },
  externalExecution: { enabled: true, tools: [{ id: "crm.update_account_status", version: "1.0.0" }] },
});
```

A global enable flag is not enough. The Tool must declare trusted `external` metadata (`operation`, `targetSystem`, `providerIdempotency`).

## 2. Actual SDK usage

`pnpm proof:external-execution` installed `@aao/framework@0.1.0-alpha.7` outside the monorepo from packed tarballs.

## 3. CLI sequence

```text
aao run crm-account-status --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals list --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
aao runs inspect run-001 --format json
```

## 4. External resource state

Reference HTTP CRM, synthetic `account-001`, independent JSON file:

| Moment | status | resourceVersion | mutations | invocations |
| --- | --- | --- | --- | --- |
| before | pending | 1 | — | — |
| after process A | pending | 1 | 0 | 0 |
| after process B | pending | 1 | — | — |
| after process C | verified | 2 | 1 | 1 |
| after process D | verified | 2 | 1 | 1 |

Handler output `verified: true`, `replayed: false`. Duplicate resume did not PUT again.

## 5. Approval-to-action binding

Approval node `approve` fingerprints the `proposal` subject. `executeTool` matches that fingerprint to the Tool input. Changed arguments are `TOOL_APPROVAL_BINDING_MISMATCH` with zero handler calls. Passing the approval node does not authorize an unrelated Tool.

## 6. Authorization and zero-call evidence

Without `externalExecution`, `external_side_effect` remains `TOOL_PERMISSION_UNSUPPORTED` / preflight failure. Missing Approval, unauthorized requester, unauthorized/self reviewer, rejected proposal, and destructive Tools never reach the HTTP handler. Baseline `SUPPORTED_TOOL_PERMISSION_CLASSES` is still `["read_only", "write_draft"]`.

## 7. Crash recovery and ambiguous outcomes

Intent is journaled before the handler. Confirmed evidence is reused without a second handler call. `unknown` / `effect_unconfirmed` is `TOOL_EXTERNAL_RECOVERY_BLOCKED` (no blind retry). The reference provider accepts a stable idempotency key; that is provider-specific, not exactly-once.

## 8. Duplicate-execution protection

Process D resumed the completed Run. CRM mutations stayed `1`. Same `toolExecutionId`.

## 9. Single-writer lock

Sprint 33's PID file lock treated non-`ESRCH` errors as dead and used unique graves, which allowed a second taker to rename a live lock. The store now uses `<root>/.writer.lock/owner.json`, exclusive `mkdir`, token-keyed graves left in place, and fail-closed unknown ownership. Subprocess race: one writer. Not a distributed lock.

## 10. Studio-ready inspection

`aao runs inspect` / `ExternalActionInspection`: proposal Tool/operation/target, approval id and fingerprint, intent, invocation state, confirmed evidence, recovery status.

## 11. SDK and security qualification

Bound to `505c0fde5370841d0703e65531dc359588b4adbd`.

| Gate | Result |
| --- | --- |
| `pnpm check` (typecheck, lint, 3093 tests, eval ci/adapters) | PASS |
| `pnpm --filter @aao/durability smoke` | `SPRINT_14_DURABLE_EXECUTION_SMOKE_OK` |
| `pnpm proof:external-execution` | four-process HTTP mutation PASS |
| `pnpm proof:durable-framework` | PASS |
| `pnpm proof:document-intelligence` | PASS |
| `pnpm proof:security-hardening` | 77/77 |
| `pnpm proof:developer-experience` | npm + pnpm PASS |
| `pnpm release:verify:sdk` | 11/11 `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`; 0 advisories |

Patched Zod 4.6.7 / ADR-040 unchanged. No new production dependencies.

## 12. Decisions, limitations, blockers

[ADR-042](../../decisions/ADR-042-governed-external-execution.md). Destructive and sensitive-data classes remain blocked. The CRM is a local reference service, not a production integration. No exactly-once claim. No multi-host lock. No public npm publish. Studio is not implemented.

## 13. Git

Branch `sprint-34-governed-external-execution`. Implementation `63acc8a`. Qualification `505c0fd`. Not pushed, not merged, not tagged.

## 14. Recommended Sprint 35

A real business-provider integration (CRM/ERP) behind the same gate: host-owned credentials outside fingerprints, provider-specific reconcile, operator handling of unresolved outcomes. Not a second execution system.
