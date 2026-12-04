# Sprint 39 — native visualization, optional Studio install, local product candidate

Status: **local fixture product improved; optional Studio independently installable from packed tarballs; live EspoCRM/Ollama and independent human adoption remain unverified**. SDK identity **`0.1.0-alpha.9`**.

Qualified source for packed artifacts and release gates: `19ad9e89ddd7479ff9e9ac9346887a9c7e0eafdd` on `sprint-39-product-release`. This document may sit on a later documentation-only commit.

## Markers

Verified in this record:

- `AAO_NATIVE_WORKFLOW_VISUALIZATION_VERIFIED`
- `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`
- `SDK_SECURITY_PASS`
- `AAO_STUDIO_SECURITY_PASS` — `npm audit --omit=dev` on an isolated install of the 18 SDK tarballs plus optional `@aao/studio` and `@aao/control-plane` (0 advisories). Not the same committed verifier as `pnpm release:verify:security`; that gate covers Framework SDK only.
- `AAO_SDK_RELEASE_CANDIDATE_READY` (`pnpm release:verify:sdk`, includes Local V1)

Not emitted:

- `AAO_INDEPENDENT_CONSUMER_JOURNEY_VERIFIED` — automated fresh-consumer scripts are not an independent human.
- `AAO_LOCAL_PRODUCT_RELEASE_CANDIDATE_READY` — live-provider and human-adoption gates remain open.
- Public publication / `@aao` namespace ownership.

Preserved:

- `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`

## 1. Visualization

Independent TypeScript/React/SVG (no third-party graph library):

- Longest-path ranks (Kahn), barycentric lane order, measured node width, orthogonal channels with restrained corners and arrowheads.
- Four-column wrap is not the primary layout.
- Groups only when a bounding box does not cover a different responsibility (canonical kind + permission class; never node names).
- Modes share one compiled plan. Execution does **not** highlight edges without canonical transition evidence (none is exposed today).
- Fit contains without a scale floor; default view prefers 100% and pan/scroll.
- Search, structured list alternative, keyboard (`+`/`-`, `0` Fit, arrows, `c` center, `f` waitpoint).

Presentation never becomes an execution source. Layout does not change workflow fingerprints.

## 2. Screenshots

Captured from `http://127.0.0.1:4000/studio` against `examples/account-qualification` (`AAO_EXECUTION_MODE=fixture`):

- [Overview](studio-39/01-overview-1440.png)
- [Integration Hub](studio-39/01-integration-hub-1440.png)
- [Integration detail](studio-39/02-integration-detail-1440.png)
- [Capability Library](studio-39/03-capability-library-1440.png)
- [Evaluation Lab](studio-39/05-evaluation-lab-1440.png)
- [Architecture graph](studio-39/07-workflow-architecture-1440.png)
- [Approval review](studio-39/08-approval-review-1440.png)
- [Unresolved external](studio-39/09-unresolved-external-1440.png)
- [Hub 1280×800](studio-39/11-integration-hub-1280.png)
- [Explorer 1024×720](studio-39/12-workflow-explorer-1024.png)
- [Node inspector](studio-39/13-node-inspector-1440.png)
- [Execution waitpoint](studio-39/14-execution-waiting-1440.png)
- [Governance waitpoint](studio-39/15-governance-waiting-1440.png)
- [Completed run](studio-39/16-completed-execution-1440.png)

Sprint 38 comparison set remains in [studio-38](studio-38/).

## 3. Graph architecture

Pipeline: compiled plan → visual projection (`graph-semantics.ts`) → deterministic layout (`graph-layout.ts`) → orthogonal routing → React/SVG canvas (`WorkflowCanvas.tsx`) with execution/governance overlays. Viewport and selection are local UI state.

## 4. Independent installation

Preferred path: packed `@aao/studio` (pre-built assets; React is not a runtime npm dependency of that package) + packed `@aao/control-plane` (existing Fastify). Framework SDK still does not list React.

```bash
pnpm sdk:pack
pnpm studio:pack
# outside the monorepo:
npm install /path/to/docs/release/out/sdk/*.tgz /path/to/docs/release/out/studio/*.tgz
npx aao studio --demo
```

SDK-only install exits `AAO_STUDIO_UNAVAILABLE`. Commands: [studio-installation.md](studio-installation.md).

Proof: `pnpm proof:studio-install` on `19ad9e89ddd7479ff9e9ac9346887a9c7e0eafdd` printed `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`. Artifact hashes:

- `@aao/studio` `90fce254d704e24a5cb41561e6bd975bc53077a93d4abe037057f34d89a043de`
- `@aao/control-plane` `a465ac6b3804c85f4809c386cde60150dc9ed8618c0bbd0c90a8f81a356d4a13`

## 5. Fresh-consumer onboarding

Automated: `pnpm proof:developer-experience` passed (`passed: true`) on the same SHA. That is not independent human adoption.

## 6. Operational demonstration (fixture)

Requester `demo.analyst` started `account-qualification` (`acc001` / `well_supported`). Reviewer `demo.manager` approved. Requester resumed to **COMPLETED** with a confirmed journaled apply. Separate run `acc-ambiguous` ended with **Resume unavailable** and no retry control.

Also passed on this SHA: `pnpm proof:durable-framework`, `pnpm proof:external-execution`, `pnpm proof:document-intelligence`.

## 7. Live providers

No `AAO_ESPOCRM_*` or Ollama variables in this environment. Follow [integrate-real-provider.md](../guides/integrate-real-provider.md). Do not substitute fixtures.

## 8. Artifact identities

- Packed version: `0.1.0-alpha.9` (CLI Studio resolver and optional Studio archives differ from `0.1.0-alpha.8`).
- Framework: 18 tarballs, `docs/release/out/sdk/manifest.json`, `sourceCommit` `19ad9e89ddd7479ff9e9ac9346887a9c7e0eafdd`, `worktreeClean: true`.
- Studio: 2 tarballs, `docs/release/out/studio/manifest.json`, same commit.

`GET https://registry.npmjs.org/@aao%2fframework` returned **404**. That is not ownership of the `@aao` scope.

## 9. Security qualification

- `pnpm release:verify:security` → `SDK_SECURITY_PASS` (npm and pnpm runtime audits, 0 advisories, same SHA).
- Optional Studio+control-plane installed with the SDK tarballs: `npm audit --omit=dev` → 0 advisories; `react` is not present as an installed package in that consumer (`AAO_STUDIO_SECURITY_PASS` as an isolated audit, not the SDK verifier).

## 10. Known limitations

- Visual editing is out of scope.
- Canonical inspection does not expose observed transition identities; Execution mode does not invent edge traversal.
- Semantic groups are omitted when they would cover mixed responsibilities.
- Live EspoCRM/Ollama unverified.
- Independent human onboarding unverified.
- Public npm unpublished; namespace rights unverified.
- Studio security uses a one-off audit, not a committed `release:verify:studio-security` script.

## 11. Human adoption

**Not yet verified.** No independent developer completed onboarding in this sprint.

## 12. Publication prerequisites

Clean Local V1 + SDK candidate + SDK security are recorded for `19ad9e89ddd7479ff9e9ac9346887a9c7e0eafdd`. Remaining: authorized `@aao` publication rights, public npm, live-provider proof, independent human onboarding. No remote tag, push, or publish was performed from this sprint.

## 13. Git

Branch: `sprint-39-product-release`.

Qualification HEAD: `19ad9e89ddd7479ff9e9ac9346887a9c7e0eafdd`.

Canonical gates on that SHA:

- `pnpm run typecheck` pass
- `pnpm run test` 250 files / 3146 tests pass
- `aao eval ci` PASS
- `aao eval adapters` PASS
- `pnpm release:verify:sdk` → `AAO_SDK_RELEASE_CANDIDATE_READY`
- `pnpm release:verify:security` → `SDK_SECURITY_PASS`
- `pnpm proof:studio-install` → `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`
- `pnpm proof:developer-experience` passed
- `pnpm proof:durable-framework` → persistent approvals / cross-process resume / durable SDK consumer
- `pnpm proof:external-execution` → approval-bound mutation / recovery safety
- `pnpm proof:document-intelligence` fixture proof

Not pushed. Not merged.
