# Sprint 39 — native visualization, optional Studio install, local product candidate

Status: **local fixture product improved and independently installable as packed optional packages; live EspoCRM/Ollama and independent human adoption remain unverified**. SDK identity **`0.1.0-alpha.9`**.

## Markers

Emit only when individually verified in this record:

- `AAO_NATIVE_WORKFLOW_VISUALIZATION_VERIFIED` — browser inspection of the compiled account-qualification graph (Architecture / Execution / Governance), orthogonal ranks, Fit without an 82% floor, node inspector.
- `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED` — only after `pnpm proof:studio-install` on packed tarballs (see qualification below).
- `AAO_INDEPENDENT_CONSUMER_JOURNEY_VERIFIED` — **not emitted**. Automated fresh-consumer scripts are not an independent human.
- `AAO_LOCAL_PRODUCT_RELEASE_CANDIDATE_READY` — **not emitted** while live-provider and human-adoption gates remain open.
- `AAO_STUDIO_SECURITY_PASS` / `SDK_SECURITY_PASS` — **not emitted** until `pnpm release:verify:security` is run on a clean commit of this candidate.
- `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED` — this environment has no EspoCRM or Ollama.

## 1. Visualization

Independent TypeScript/React/SVG (no third-party graph library):

- Longest-path ranks (Kahn), barycentric lane order, measured node width, orthogonal channels with restrained corners and arrowheads.
- No four-column wrap.
- Groups only when a bounding box does not cover a different responsibility (canonical kind + permission class; never node names).
- Modes share one compiled plan. Execution does **not** highlight edges without canonical transition evidence (none is exposed today).
- Fit contains without a scale floor; default view prefers 100% and pan/scroll.
- Search, list alternative, keyboard (±, 0 Fit, arrows, `c` center, `f` waitpoint).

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

## 3. Independent installation

Preferred path: packed `@aao/studio` (pre-built assets; React not a runtime dependency) + packed `@aao/control-plane` (existing Fastify). Framework SDK unchanged in that it still does not list React. Commands: [studio-installation.md](studio-installation.md).

## 4. Fixture operational demonstration

Requester `demo.analyst` started `account-qualification` (`acc001` / `well_supported`). Reviewer `demo.manager` approved. Requester resumed to **COMPLETED** with a confirmed journaled apply. Separate run `acc-ambiguous` ended with **Resume unavailable** and no retry control.

## 5. Live providers

No `AAO_ESPOCRM_*` or Ollama variables in this environment. Follow [integrate-real-provider.md](../guides/integrate-real-provider.md). Do not substitute fixtures.

## 6. Human adoption

**Not yet verified.** No independent developer completed onboarding in this sprint.

## 7. Git

Branch: `sprint-39-product-release`.
