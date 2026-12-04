# Sprint 39 — local product candidate changelog

Identity: Framework and optional Studio archives `0.1.0-alpha.9` (CLI Studio resolution and optional distribution changed since `0.1.0-alpha.8`).

## Added

- Native Sugiyama-style Studio graph (longest-path ranks, barycentric ordering, measured nodes, orthogonal edges).
- Architecture / Execution / Governance information modes on one compiled plan.
- Contextual node inspector with progressive disclosure.
- Optional packed `@aao/studio` (static assets) and `@aao/control-plane` (existing Fastify host).
- Independent install proof script `pnpm proof:studio-install`.

## Changed

- Workflow Explorer is graph-first.
- Fit-to-view no longer uses an 82% scale floor.
- Evaluation Lab case table can filter mismatches and expected denials.
- Overview lists pending Approvals before recent Runs.

## Not in this candidate

- Visual workflow editing.
- Public npm publication.
- Live EspoCRM / Ollama (still `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED` unless an authorized environment is supplied).
- Independent human adoption (not yet verified).
