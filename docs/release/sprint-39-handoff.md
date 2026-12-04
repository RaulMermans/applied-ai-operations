# Sprint 39 — Independent adoption, release qualification, and product completion

Sprint 38 closed the last planned **functional** Studio development sprint. Sprint 39 is adoption and qualification, not a new product surface.

Implemented visualization and optional Studio packing are recorded in [sprint-39-completion.md](sprint-39-completion.md). Remaining gates: live EspoCRM/Ollama, independent human adoption, `pnpm check` / `release:verify:sdk` / `release:verify:security` on the candidate SHA, public npm (unauthorized).

## Do not reopen

No-code editors, marketplaces, SaaS, SSO, a second evaluation engine, automatic baseline promotion, public npm.

## Studio install as it stands

```bash
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```
