# Sprint 36 — Studio backend requirements

Studio is not implemented in Sprint 35. It must read canonical records, not invent a frontend persistence model.

## Authoritative sources already available

| Studio need | Source |
| --- | --- |
| Project metadata | `aao.project.json` / `aao doctor` |
| Workflow definition and compiled topology | Workflow DSL `compileWorkflow` / `planFingerprint` |
| Tools and integrations | registered Tool specs + `externalExecution.tools` |
| Provider readiness | host-declared env + `ESPOCRM_PROVIDER_CAPABILITIES` (claim, not a health probe) |
| Run lifecycle | `inspectDurableRun` |
| Model invocation metadata | Trace `model.call.*` (identity, usage; never messages) |
| Proposed external action | `externalActions[].proposal` via inspection |
| Before/after fields | proposal arguments + confirmed evidence (`beforeType` / `afterType`) |
| Approval status and reviewer | durable Approval inspection |
| External outcome and verification | `externalActions[].outcome` |
| Unresolved operations | `outcome.status` `unknown` / `effect_unconfirmed`, or invoked without confirmation |
| Evaluation results | Eval Runtime reports (offline) |
| Trace and Audit | `@aao/observability` stores |

## Gaps to expose in Sprint 36 (API only)

- A read-only aggregation of the rows above for one project root.
- Explicit `providerReady: NOT_VERIFIED | READY` derived from host-supplied evidence, never guessed.
- Surface `verified: true` evidence as required; omit fabricated flags.

Do not add a Studio-owned Run store.
