# Sprint 39 — Independent adoption, release qualification, and product completion

Sprint 38 closed the last planned **functional** Studio development sprint. Sprint 39 is adoption and qualification, not a new product surface.

## Remaining work

1. **Independent Studio distribution.** `aao studio` already fails closed with `AAO_STUDIO_UNAVAILABLE` when `@aao/control-plane` and `apps/studio` are absent. Choose the smallest path: document a source-checkout `pnpm --filter @aao/studio…` experience, or ship an optional workspace package that is still outside `@aao/framework` `files`. Do not add a second bundler or cloud host.
2. **Live EspoCRM + Ollama.** Still `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED` unless an authorized disposable environment is supplied. Do not substitute fixtures.
3. **Release qualification.** Run `pnpm check`, `pnpm release:verify:sdk`, and `pnpm release:verify:security` on the candidate SHA. Do not advance the SDK identity unless Framework distributed contents change.
4. **Operator docs for someone who did not build AAO.** Keep Studio as the visual path; CLI remains the automation path.

## Do not reopen

No-code editors, marketplaces, SaaS, SSO, a second evaluation engine, automatic baseline promotion, public npm.

## Studio install as it stands

```bash
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```
