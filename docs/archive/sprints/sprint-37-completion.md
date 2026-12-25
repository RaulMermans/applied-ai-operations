# Sprint 37 — Studio execution and governance

Status: **operational Studio verified on fixture CRM + scripted model; live EspoCRM/Ollama remain unverified**. SDK identity unchanged at `0.1.0-alpha.8`.

## 1. What operators can now do

From AAO Studio, a host-attested requester can select CRM account qualification, submit validated JSON input, start a durable Run, inspect the compiled graph and node activity, and resume after an eligible reviewer resolves the exact Approval. A viewer session can inspect only. Self-approval is refused. Duplicate resume reuses the confirmed journal and does not repeat the fixture mutation.

## 2. Browser screenshots

Captured from `http://127.0.0.1:4000/studio` against `examples/account-qualification` (`AAO_EXECUTION_MODE=fixture`):

- [Workflow Explorer 1440×900](../studio/studio-37/workflow-explorer-1440.png)
- [Workflow Explorer 1280×800](../studio/studio-37/workflow-explorer-1280.png)
- [Workflow Explorer 1024×720](../studio/studio-37/workflow-explorer-1024.png)
- [Run Inspector waiting](../studio/studio-37/run-inspector-waiting-1440.png)
- [Approval detail (self-approval refused)](../studio/studio-37/approval-self-denied-1440.png)
- [Approval before/after](../studio/studio-37/approval-before-after-1440.png)
- [Completed Run with verified fixture action](../studio/studio-37/run-completed-1440.png)
- [Completed inspector viewport](../studio/studio-37/run-inspector-completed-viewport-1440.png)
- [Overview (unresolved count 0)](../studio/studio-37/overview-1440.png)
- [Audit](../studio/studio-37/audit-1440.png)

No journaled `unknown` / `effect_unconfirmed` outcome existed in this fixture journey. The inspector classifies those states when the durability journal records them; they were not fabricated for screenshots.

## 3. Operational walkthrough (browser)

1. Launch `node apps/control-plane/dist/server.js --project examples/account-qualification` with `AAO_EXECUTION_MODE=fixture`.
2. Sign in as `demo.analyst` (requester token).
3. Open CRM account qualification, submit `{ "accountId": "acc001", "scenario": "well_supported" }`.
4. Run `48de18ee-9727-4ee1-9672-6a04e4c65689` waited at `approve` with Trace `healthy` and planned `apply` / `done`.
5. Requester Approve posted and returned `STUDIO_FORBIDDEN` (self-approval).
6. Sign in as `demo.manager`, inspect Customer → Partner, Approve; confirmation `approved by demo.manager` (effect not yet executed).
7. Requester Resume completed the Run. External action: `Executed and verified` / `confirmed` / `mutated: true` / `verified: true`.
8. Duplicate resume returned `COMPLETED` with a single journaled action (`providerInvocationState: called`, `recoveryStatus: not_needed`).
9. A second Run was rejected in Studio (`rejected by demo.manager`).

Automated twin: `examples/account-qualification/test/studio-operations.test.ts`.

## 4. Identity and governance

Process-issued viewer (one-time), requester, and reviewer tokens. Exact Origin, CSRF, JSON mutations, no-store on protected responses, loopback only. `--project` inspection HTML/API require a Studio session. See [ADR-045](../../decisions/ADR-045-studio-operational-boundary.md).

## 5. Run Inspector and Trace

New Studio-enabled host executions write Trace under the project state root. Overlay uses `getAdvancedRunInspection`. Historical Runs without traces stay unavailable. Tokens/durations render `unknown` when absent.

## 6. Approval and continuation

Resolve uses the canonical Approval API with re-read fingerprint and subject. Resume uses the requester host, not the reviewer. Pending Approval resume is refused by the runtime.

## 7. External action inspection

Journaled rows distinguish awaiting authorization, authorized but not executed, executed and verified, rejected, failed before effect, unknown, and unconfirmed. Confirmed HTTP is not implied: confirmation requires handler `verified: true` evidence.

## 8. Security findings and resolution

| Finding | Resolution |
| --- | --- |
| All logins were `local.studio.operator` | Host-attested viewer / requester / reviewer |
| Bootstrap token reusable | Viewer token is one-time; operational tokens are process-scoped and revocable |
| Origin accepted any loopback host | Exact allowed origin (scheme + host + port) |
| `/` and `/api/v1/inspection/*` unauthenticated on `--project` | Session required when `protectInspection` |
| Writer lock for server lifetime | Lock claimed only around mutations, then released |

A local bootstrap token is not enterprise authentication.

## 9. Remaining limitations

- Live EspoCRM and Ollama: `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`.
- No unresolved external-action journal in the fixture browser journey (UI path exists).
- Integration Hub, Capability Library, Evaluation Lab: Sprint 38.
- Hash-chained Audit is not independently tamper-proof on a compromised host.
- Packed SDK still does not include Studio (`AAO_STUDIO_UNAVAILABLE`).

## 10. SDK distribution

`@aao/framework` files and dependencies are unchanged (no React/Vite). Studio remains optional workspace packages. Candidate identity stays `0.1.0-alpha.8`.

## 11. Git

Branch `cursor/sprint-37-studio-execution-governance-8ebf`. Not pushed (assignment).

## 12. Sprint 38

Integration Hub, Capability Packs library, Evaluation Lab. Independent Studio distribution only if it needs no extra infrastructure.

Markers (verified in this environment):

- `SPRINT_37_STUDIO_OPERATIONS_COMPLETE`
- `AAO_STUDIO_WORKFLOW_EXECUTION_VERIFIED`
- `AAO_STUDIO_APPROVAL_GOVERNANCE_VERIFIED`
- `AAO_STUDIO_RUN_INSPECTOR_VERIFIED`

Not emitted: `AAO_STUDIO_VISUAL_ACCEPTANCE_COMPLETE` (no authentic unresolved-outcome screenshot).
