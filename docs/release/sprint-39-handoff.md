# Sprint 39 — Independent adoption, release qualification, and product completion

Sprint 39 implemented native visualization and optional Studio packing. Record: [sprint-39-completion.md](sprint-39-completion.md).

## Remaining (do not waive)

- Live EspoCRM / Ollama: `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`
- Independent human onboarding: not verified
- Public npm and `@aao` namespace rights: unpublished (`@aao/framework` 404); ownership not claimed
- Remote push, tag, and merge: not authorized in this sprint

## Do not reopen

No-code editors, marketplaces, SaaS, SSO, a second evaluation engine, automatic baseline promotion, public npm without explicit authorization.

## Studio install as it stands

```bash
pnpm sdk:pack
pnpm studio:pack
# or from source:
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```
