# Sprint 39 — local product candidate changelog

Identity: Framework and optional Studio archives `0.1.0-alpha.9` (CLI Studio resolution and optional distribution changed since `0.1.0-alpha.8`). Studio compiled assets change in this closure; pack identity must be advanced after a clean `pnpm studio:pack`.

## Added

- Native Studio graph (longest-path ranks, barycentric ordering, adaptive wrap/orientation, orthogonal edges).
- Architecture / Execution / Governance information modes on one compiled plan.
- Contextual node inspector with progressive disclosure.
- Optional packed `@aao/studio` (static assets) and `@aao/control-plane` (existing Fastify host).
- Independent install proof `pnpm proof:studio-install` (now includes an automated fixture consumer journey).
- Studio distribution security inventory `pnpm release:verify:studio-security`.
- EVO X3 live-provider setup guide (not a live run).

## Changed

- Initial overview fits the complete graph; **Fit all** has no 20% scale floor.
- Run Inspector focuses the current waitpoint; **Fit all** returns to the overview.
- Node labels are humanized in presentation only. Identifiers stay in Technical identifiers.
- Long-span edges route around intermediate nodes; rank channels stay out of occupied boxes.
- Evaluation Lab case table can filter mismatches and expected denials.
- Overview lists pending Approvals before recent Runs.

## Not in this candidate

- Visual workflow editing.
- Public npm publication.
- Live EspoCRM / Ollama (still `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED` unless an authorized environment is supplied).
- Independent human adoption (not yet verified).
- Automated consumer journey is not human adoption.
