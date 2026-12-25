# Sprint 39 — native visualization, optional Studio install, local product candidate

Status: **functional fixture product is closed at source; visual graph composition and waitpoint focus are improved on this branch; packed-artifact, live-provider, and human-adoption gates remain open until re-run on a clean committed SHA**. SDK identity **`0.1.0-alpha.9`**.

Previous packed qualification: `19ad9e89ddd7479ff9e9ac9346887a9c7e0eafdd` (merged to `main` as `505ab8fcfd1f65d340f143fb3276c59342c70d86`). This closure changes Studio compiled assets, so that SHA does **not** describe the current frontend.

## Markers

Previously recorded on `19ad9e8` (do not reuse for this worktree until pack + proofs re-run):

- `AAO_NATIVE_WORKFLOW_VISUALIZATION_VERIFIED`
- `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`
- `SDK_SECURITY_PASS`
- `AAO_STUDIO_SECURITY_PASS` (isolated npm audit only)
- `AAO_SDK_RELEASE_CANDIDATE_READY`

This closure:

- Graph unit tests on linear, branching, and converging fixtures pass (`apps/studio/test/graph-layout.test.ts`).
- Browser screenshots captured from `http://127.0.0.1:4000/studio` against `examples/account-qualification` (`AAO_EXECUTION_MODE=fixture`).
- Committed verifier `pnpm release:verify:studio-security` exists; it has **not** been run on a clean SHA of this branch.
- Extended `pnpm proof:studio-install` exists; it has **not** been run against newly packed tarballs of this branch.

Not emitted:

- `AAO_INDEPENDENT_CONSUMER_JOURNEY_VERIFIED` — automated scripts are not an independent human.
- `AAO_LOCAL_PRODUCT_RELEASE_CANDIDATE_READY` — live-provider, human-adoption, and current packed identity remain open.
- Public publication / `@aao` namespace ownership.

Preserved:

- `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`

## 1. Visualization

Independent TypeScript/React/SVG (no third-party graph library):

- Longest-path ranks, barycentric lane order, measured node width, orthogonal routing with restrained corners.
- Adaptive composition: ranked horizontal/vertical, or serpentine wrap so a linear workflow fits the canvas.
- Groups only when a bounding box does not cover a different responsibility (canonical kind + permission class; never node names).
- Modes share one compiled plan. Execution does **not** highlight edges without canonical transition evidence.
- **Fit all** contains without a 20% scale floor and centers the graph. Interactive zoom still has a 5% floor.
- Run Inspector initial view is the current waitpoint; **Fit all** returns to the complete overview. ResizeObserver refits while the view is locked to overview or waitpoint.
- Human-readable labels; kind bar + mark; status captions in Execution/Governance. Technical ids stay in the inspector disclosure.
- Search, list alternative, keyboard (`+`/`-`, `0` Fit all, arrows, `c` inspect, `f` waitpoint).

Presentation never becomes an execution source. Layout does not change workflow fingerprints.

## 2. Screenshots

Captured from `http://127.0.0.1:4000/studio` against `examples/account-qualification` (`AAO_EXECUTION_MODE=fixture`):

- [Architecture graph (complete overview)](../studio/studio-39/07-workflow-architecture-1440.png)
- [Node inspector](../studio/studio-39/13-node-inspector-1440.png)
- [Execution waitpoint](../studio/studio-39/14-execution-waiting-1440.png)
- [Governance waitpoint](../studio/studio-39/15-governance-waiting-1440.png)

Compared with the Sprint 39 set taken before this closure: the architecture shot is no longer a clipped horizontal chain. Waitpoint shots focus Approve instead of the first three nodes.

Unchanged Hub/Lab shots from the earlier set remain in [studio-39](../studio/studio-39/). Sprint 38 comparison remains in [studio-38](../studio/studio-38/).

## 3. Graph architecture

Pipeline: compiled plan → visual projection (`graph-semantics.ts`) → deterministic layout (`graph-layout.ts`) → orthogonal routing → React/SVG canvas (`WorkflowCanvas.tsx`). Viewport and selection are local UI state.

## 4. Independent installation

Preferred path: packed `@aao/studio` + packed `@aao/control-plane`. See [studio-installation.md](../../release/studio-installation.md).

`pnpm proof:studio-install` now also drives the fixture operational journey (inspect, start, exact Approval, reviewer resolve, requester resume, confirmed outcome, shutdown). That marker is `AAO_STUDIO_AUTOMATED_CONSUMER_JOURNEY_VERIFIED` when the proof is run on packed artifacts bound to the current commit. It is **not** independent human adoption.

## 5. Fresh-consumer onboarding

Automated: `pnpm proof:developer-experience` on `19ad9e8`. Not re-run on this branch. Not independent human adoption.

## 6. Operational demonstration (fixture)

Requester `demo.analyst` started `account-qualification` (`acc001` / `well_supported`) from Studio in this environment. The Run waited on Approve. Screenshots 14–15 record that waitpoint. Approval resolve/resume were not required for those shots.

## 7. Live providers

No `AAO_ESPOCRM_*` or Ollama variables in this environment. Follow [evo-x3-live-provider.md](../../guides/evo-x3-live-provider.md). Do not substitute fixtures.

## 8. Artifact identities

Packed version remains `0.1.0-alpha.9`. Studio **contents** change in this closure; `pnpm studio:pack` (and SDK pack if Framework files change) must be re-run on a clean commit before quoting hashes.

## 9. Security qualification

- SDK: `pnpm release:verify:security` on `19ad9e8` was `SDK_SECURITY_PASS`. Stale for this branch until re-run.
- Studio distribution: method in [studio-distribution-security.md](../../release/studio-distribution-security.md). Command: `pnpm release:verify:studio-security`. Policy tests pass. The network audit is **not** recorded for this SHA.

## 10. Known limitations

- Visual editing is out of scope.
- Canonical inspection does not expose observed transition identities; Execution mode does not invent edge traversal.
- Semantic groups are omitted when they would cover mixed responsibilities.
- Live EspoCRM/Ollama unverified.
- Independent human onboarding unverified.
- Public npm unpublished; namespace rights unverified.

## 11. Human adoption

**Not verified.**

## 12. Publication prerequisites

Remaining: current packed identity + security on this source, authorized `@aao` publication rights, public npm, live-provider proof, independent human onboarding. No remote tag, push, or publish was performed from this assignment.

## 13. Git

Branch: `cursor/sprint-39-final-release-5094` off `505ab8fcfd1f65d340f143fb3276c59342c70d86`.

Verified locally on this work:

- `apps/studio/test/graph-layout.test.ts` 15 pass
- `packages/framework/test/studio-security.test.ts` 4 pass
- `pnpm --filter @aao/studio build` pass
- Browser screenshots listed above

Not run on this dirty/changed tree: `pnpm check`, `pnpm sdk:pack`, `pnpm studio:pack`, `pnpm proof:studio-install`, `pnpm release:verify:sdk`, `pnpm release:verify:security`, `pnpm release:verify:studio-security`.
