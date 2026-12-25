# Sprint 40 — structural consolidation, Studio tests, SDK dogfood

Baseline `461f4e1`. Qualified commit `f17612229d2648bd1021b217f5d45923de926d35`. This record was committed after it and changes documentation only. No `packages/*` source, permission or runtime abstraction changed. Next steps: [sprint-40-handoff.md](sprint-40-handoff.md).

## Outcome

| Measure | Before | After |
| --- | --- | --- |
| Operator UIs | 2 | 1 ([ADR-046](../../decisions/ADR-046-studio-is-the-only-operator-ui.md)) |
| `apps/control-plane/src/ui.ts` | 1,535 lines | removed |
| Control plane + Studio source | | +549 / −1,764 lines |
| Studio tests | 15 (graph layout only) | 47 |
| Repository tests | 3,162 in 252 files | 3,200 in 256 files |
| `project-source.ts` | 609 lines | 523, demo code in `demo-aggregation.ts` |
| README logo (dark / light) | 508 KB / 175 KB | 181 KB / 107 KB |
| ADRs sharing number 036 | 2 | 1 |

## Removed UI assertions and their replacements

| Removed assertion | Replacement |
| --- | --- |
| Overview renders, demo label, Run links, `NOT_VERIFIED` | `inspection.test.ts` redirects and provenance; `app.test.tsx` Run list and pack readiness |
| Escaping, no mutation controls | `app.test.tsx`: hostile evidence is text; an inspection session has no usable mutation control |
| Run detail: status, timeline, node selection, attempts, no "Total Attempts" | `inspection.test.ts` through the Studio API; `run-detail.test.tsx` rendered |
| `UNKNOWN` for incomplete Runs | `inspection.test.ts`, Sprint 27 smoke |
| Safe 404, no stack trace | `inspection.test.ts`, plus hostile identifiers are not echoed |
| Method, host and origin refusals | Unchanged |
| Pack diagnostics page | Studio readiness equals the JSON API report |
| CLI = HTTP = UI (Sprint 28 smoke) | CLI = HTTP = Studio API |
| No-script CSP (security suite) | Exact `script-src 'self'`, no `unsafe-inline` or `unsafe-eval`, no inline script or handler. **Different, not identical:** the old page ran no script at all |

New server-side test: a forged review session for the requester, bound to either host, is refused with 403 and the Approval stays pending.

## Defects found and fixed

- Studio kept the previous Approval's decision buttons on screen when the next one failed to load.
- Studio always showed token usage as unknown, because it read fields the API does not send.
- A Run load error survived refresh; non-JSON error responses surfaced as a `SyntaxError`; encoded route identifiers were not decoded.

## SDK friction fixed

1. Consumer scripts dropped `NODE_EXTRA_CA_CERTS`, so npm hung behind a TLS-inspecting proxy. Six scripts now share `scripts/child-env.mjs`, which passes it only when the parent sets it.
2. The packed approval example accepted any error as "self-approval blocked". Its requester was really refused for lacking the approver role. It now proves the self-approval rule itself, the pending refusal, the Approval record and the refusal of a second decision.
3. Onboarding guides required Node 20, which `engines` refuses. They now say Node 22.

## Verification on the qualified commit

| Command | Result |
| --- | --- |
| `pnpm check` (fresh clone) | Pass: typecheck, lint, 3,200 tests, `eval ci` PASS, `eval adapters` PASS |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY`: 27 Local V1 gates, packed npm consumer 21.5 s, pnpm consumer 18.4 s |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories with npm and pnpm |
| `pnpm sdk:pack`, `pnpm studio:pack` | Pass, 18 + 2 archives |
| `pnpm proof:studio-install` | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED` |
| `pnpm release:verify:studio-security` | Pass, 0 advisories |
| `pnpm proof:account-qualification` | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |

A browser check during the sprint, before the final commit, opened the Run inspector and pack readiness in Chromium: locally after sign-in, and on the hosted-demo server without a token.

## Not verified

- Live EspoCRM and Ollama: `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`.
- The deployed Cloud Run demo: tested locally, not redeployed.
- Independent human onboarding, and public npm publication.
