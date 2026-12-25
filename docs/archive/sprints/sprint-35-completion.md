# Sprint 35 — Live integration and business workflow proof

Status: **implementation complete; live EspoCRM and live model inference not verified in this environment**. SDK candidate `0.1.0-alpha.8`. This does not publish the SDK.

## 1. What AAO can now do

An independently installed app can run a governed **Account Qualification** Workflow: retrieve a CRM account, bound a structured model assessment, wait for an eligible human Approval, apply only the approved `type` change, and persist verification evidence. Optional `@aao/integration-espocrm` stays outside the Framework closure.

Sprint 34's reference HTTP service is **not** treated as this proof.

## 2. Business scenario

Synthetic EspoCRM Account qualification: Customer → Partner when evidence supports it; otherwise abstain. Model proposes; AAO validates and a labelled test reviewer authorizes.

## 3. Real CRM and model

| Item | This environment |
| --- | --- |
| CRM | EspoCRM REST adapter implemented; disposable Compose provided. No authorized instance was running here. |
| Model | Host-owned Ollama adapter implemented. No local Ollama. Offline proof uses a scripted adapter. |
| Marker | `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED` |

## 4. Developer setup

See [integrate a real provider](../../guides/integrate-real-provider.md). Biggest friction: trusted host composition (Governance, durability, admission, credentials).

## 5–7. Execution evidence (offline)

`examples/account-qualification` four-process path with fixture CRM + scripted model: wait → approve (`demo.manager`) → mutate once → duplicate resume does not PUT again. Insufficient / contradictory / injected CRM text abstain. Invalid model output fails before mutation.

## 8. Approval and execution integrity

Reproduced: two Tool nodes with the same proposal could share one Approval. Fixed by binding consumption to `toolExecutionId`.

Reproduced: schema-valid handler output could be classified confirmed while `{ verified: true }` was fabricated and journal failures swallowed. Confirmation now requires `verified: true` evidence; journal failure after invoke is unresolved and not retried.

## 9. Provider limitations

EspoCRM: `providerIdempotency: "none"`. `versionNumber` is limited optimistic concurrency, not exactly-once. Ambiguous PUT timeouts stay unresolved.

## 10. Metrics

Not fabricated. Offline tests do not report token cost. Live latency/cost unavailable.

## 11. SDK

Identity `0.1.0-alpha.8`. Optional CRM package independently packable. Public npm unauthorized.

## 12. Studio

[Sprint 36 handoff](sprint-36-studio-handoff.md). No frontend.

## 13. Decisions

[ADR-043](../../decisions/ADR-043-espocrm-qualification-integration.md). Docker/Ollama were unavailable on this agent VM; live mutation was not started.

## 14. Git

Branch `sprint-35-live-business-integration`. Qualification HEAD `378f0ca470d5adcfd639182907787517bdd7c40e` (`pnpm check` + `pnpm sdk:pack` + `pnpm proof:account-qualification`). Not pushed (assignment).
