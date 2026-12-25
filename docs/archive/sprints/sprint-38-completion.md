# Sprint 38 — Studio Integration Hub, Capability Library & Evaluation Lab

Status: **Studio product surfaces verified on the trusted fixture project; live EspoCRM/Ollama remain unverified; independent Studio install remains Sprint 39**. SDK identity unchanged at `0.1.0-alpha.8`.

## Markers (verified)

- `SPRINT_38_STUDIO_PRODUCT_COMPLETE`
- `AAO_STUDIO_INTEGRATION_HUB_VERIFIED`
- `AAO_STUDIO_CAPABILITY_LIBRARY_VERIFIED`
- `AAO_STUDIO_EVALUATION_LAB_VERIFIED`
- `AAO_STUDIO_VISUAL_ACCEPTANCE_COMPLETE`
- `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`

## 1. New functional capabilities

- **Integration Hub** — catalog vs project declaration vs host registration vs connectivity vs live execution. Fixture EspoCRM is **blocked / NOT_VERIFIED**, not operational. Environment variables are not treated as connectivity. No generic ping.
- **Guided setup** — env names, host-owned configuration, limitations. No credential vault, no plugin load.
- **Capability Library** — Company Research, Document Intelligence, Operational Request from `createCapabilityPackCatalog`. Compatibility is canonical `validatePackCompatibility`; without a trusted registration snapshot the status is **NOT_VERIFIED**, never READY.
- **Evaluation Lab** — inspects `aao.runtime-foundation@2.0.0` plus the approved baseline. Expected `failed` cases that MATCHED are labeled expected safety denials. A requester can run the **registered** offline suite. Gate PASS is not execution authority. No baseline promotion.
- **Project settings** — identity, framework pin, execution mode, durability backend, session authority, permission classes, limitations. Read-only.
- **Operational corrections** — in-process `withWriter` serialization (file lock remains cross-process); Kahn graph layout with wrap bands; mutation responses drop unrestricted `output`.

## 2. Browser screenshots

Captured from `http://127.0.0.1:4000/studio` against `examples/account-qualification` (`AAO_EXECUTION_MODE=fixture`):

- [Integration Hub 1440×900](../studio/studio-38/01-integration-hub-1440.png)
- [Integration detail 1440×900](../studio/studio-38/02-integration-detail-1440.png)
- [Capability Library 1440×900](../studio/studio-38/03-capability-library-1440.png)
- [Pack compatibility 1440×900](../studio/studio-38/04-capability-compatibility-1440.png)
- [Evaluation Lab 1440×900](../studio/studio-38/05-evaluation-lab-1440.png)
- [Evaluation case 1440×900](../studio/studio-38/06-evaluation-case-1440.png)
- [Workflow Explorer 1440×900](../studio/studio-38/07-workflow-explorer-1440.png)
- [Approval review 1440×900](../studio/studio-38/08-approval-review-1440.png)
- [Unresolved external action 1440×900](../studio/studio-38/09-unresolved-external-1440.png)
- [Project settings 1440×900](../studio/studio-38/10-project-settings-1440.png)
- [Integration Hub 1280×800](../studio/studio-38/11-integration-hub-1280.png)
- [Workflow Explorer 1024×720](../studio/studio-38/12-workflow-explorer-1024.png)

## 3. Operator journey (fixture, truthful provenance)

1. Open project as `demo.analyst` (execute). Provenance: **PERSISTED LOCAL RECORDS — NOT VERIFIED LIVE BUSINESS OPERATIONS**.
2. Integration Hub: EspoCRM `blocked`, connectivity `NOT_VERIFIED`, live `NOT_VERIFIED`.
3. Capability Library: three versioned packs, all `NOT_VERIFIED` (no proof-registration snapshot on this host).
4. Workflow Explorer: compiled account-qualification graph; start `{ "accountId": "acc001", "scenario": "well_supported" }`.
5. Reviewer `demo.manager` approved Customer → Partner. Self-approval remains forbidden.
6. Requester resume completed the Run.
7. Unresolved path: existing journal `run.studio.ambiguous.1796398781495` (`acc-ambiguous`, outcome `unknown`). Resume control is **Resume unavailable**. No retry button.
8. Evaluation Lab: 35 cases, 10 expected safety denials MATCHED. Offline suite run from Studio ended **PASS**. Comparison uses the approved baseline; match rate is not model accuracy.

## 4. Operational integrity

| Topic | Result |
| --- | --- |
| Same-PID writer reentry | File store allows PID reentry; Studio `withWriter` serializes in-process mutations before lock release |
| Graph layout | Bounded Kahn; wrap bands; min fit 82% in the 1440 viewport |
| Mutation JSON | Status fields only; no unrestricted workflow output |
| Unresolved effects | Classified from journal; no generic retry |
| Auth | Viewer / requester / reviewer; CSRF; exact Origin |

## 5. Live providers

This environment has no authorized EspoCRM or Ollama. Fixture mode was used. `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`.

## 6. Independent Studio distribution

`aao studio` resolves `@aao/control-plane/studio` or the monorepo start entry. Packed `@aao/framework` still does not include Studio (`AAO_STUDIO_UNAVAILABLE`). Remaining work is documented in [sprint-39-handoff.md](sprint-39-handoff.md). SDK identity **not** advanced.

## 7. Remaining usability

- Linear graphs wrap at four ranks; long edges remain diagonal.
- Inbox rows for pending Approvals without a journaled action show `nodeId · permission class`, not the full business sentence.
- Evaluation Lab case table is long; there is no fabricated trend chart.

## 8. Git

Branch: `cursor/sprint-38-studio-integrations-evaluation-40f9` (local only; not pushed).
