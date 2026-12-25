# Sprint 32B — Zod isolation resolution record

Status: **historical blocked record** for the Zod-3 `0.1.0-alpha.4` candidate. Option B follow-up after ADR-040 acceptance is recorded in [sprint-32b-option-b.md](sprint-32b-option-b.md).

Markers that may be emitted: `SDK_SECURITY_BLOCKED`, `SPRINT_32B_BLOCKED`, `AAO_SCHEMA_COMPATIBILITY_VERIFIED` (Zod 3 baseline corpus only). Do **not** emit `SPRINT_32B_ZOD_MIGRATION_COMPLETE`, `AAO_ISOLATION_CONTRACT_VERIFIED` as a Zod-4 contract, `SDK_SECURITY_PASS`, or `SPRINT_32_CLOSURE_COMPLETE`.

## 1. Executive summary

Patched Zod 4.6.6/4.6.7 still adds `__zod_globalConfig` and `__zod_globalRegistry` on every supported v4/mini/core import. Option A is exhausted. Option B is the defensible architecture but changes a canonical isolation invariant, so it is recorded as [ADR-040](../../decisions/ADR-040-proposed-zod-isolation-exception.md) and **not adopted**. Canonical schemas stay on Zod 3. Independent work shipped: a dedicated schema corpus, JSON-safety in `@aao/contracts`, collection/source bounds, isolation negative cases, and SDK identity `0.1.0-alpha.4`. `GHSA-mrhx-c7xc-m3w5` remains the installed-runtime publication blocker.

## 2. Actual starting repository state

Checkout: `https://github.com/RaulMermans/applied-ai-operations`. Fetched `origin/main` at `70f74884c3bdccd0c0f6ddb9856593ecdf73c5c8`. Sprint 32A `6338f1875e78db52cbcf74c9c0201f4d0551aead` is an ancestor; the intervening merge has no tree diff from 32A. Starting worktree was clean. Branch `sprint-32b-zod-isolation-resolution` was created from that main. Node 22.23.5, pnpm 10.26.0.

## 3. Fresh baseline results

Pre-change `pnpm check` on `70f7488`: 220 files, 3,029 tests, 35/35 Foundation Evals, adapter PASS.

Post-change `pnpm check`: 236 files, 3,071 tests, 35/35 Foundation Evals, adapter PASS.

## 4. Exact Zod global-state reproduction

Fresh subprocess import of lockfile Zod 4.6.6:

| Import | Added `globalThis` keys | Symbols | `process.env` | Iterator / prototypes |
| --- | --- | --- | --- | --- |
| Zod 3.25.76 | none | none | unchanged | unchanged |
| Zod 4.6.6 classic | `__zod_globalConfig`, `__zod_globalRegistry` | none | unchanged | unchanged |
| Zod 4.6.6 mini | same two keys | none | unchanged | unchanged |
| Zod 4.6.6 core | same two keys | none | unchanged | unchanged |

The same two keys were observed on packed Zod 4.6.7. Repeated imports do not add further keys. Current `@aao/contracts`, `@aao/framework`, and `@aao/integration-documents` add none. PDF extract still adds none. The previous migration failure is exclusively these two properties.

## 5. Upstream implementation findings

`core.js` assigns `globalThis.__zod_globalConfig ??= {}` and a `$ZodRegistry` at module evaluation. Descriptors: enumerable, writable, configurable. `z.config()` `Object.assign`s into that object. `z.globalRegistry` is the same object as `__zod_globalRegistry`. Registry `_idmap` strongly holds schemas by id. Issue messages are computed lazily: an unread `safeParse` failure takes a later `customError` map. Zod 3 compatibility subpath adds no globals and is forbidden as remediation.

## 6. Threat model and cross-application risks

| Mechanism | Risk if trusted host uses it | AAO use today |
| --- | --- | --- |
| `z.config` / in-place `__zod_globalConfig` | Process-wide parse diagnostics and locale | None (source scan) |
| `z.globalRegistry` | Id collisions; unbounded schema retention | None (source scan) |
| New enumerable globals | Distinct from Iterator polyfills; still visible to `getOwnPropertyNames` | Forbidden by live isolation test |
| Untrusted workflow/MCP/model/checkpoint data | Cannot call `z.config` | Bounded JSON + schema |

AAO does not claim protection against arbitrary malicious code with host-process authority. Accidental cross-application interference from Zod global APIs is still unacceptable. Authorization and approval fingerprints are not derived from Zod globals.

## 7. Alternatives evaluated

- **A — preserve original contract with a patched import:** exhausted. All patched v4 paths add the two globals.
- **B — narrow exception:** defensible; requires maintainer approval (stopped).
- **C — validation worker:** rejected for every schema parse; no demonstrated necessity beyond document PDF workers already isolated.
- **D — replace Zod:** out of sprint scope.

## 8. Selected architecture

Stay on Zod 3. Complete independent corpus, bounds, and proofs. Propose ADR-040. Do not migrate until approval.

## 9. Security-contract change requiring approval

[ADR-040](../../decisions/ADR-040-proposed-zod-isolation-exception.md): allow only the two verified Zod 4 keys with exact descriptors; keep every other isolation assertion; forbid `z.config` / registry use in AAO sources. **Not accepted.**

## 10. Schema compatibility corpus results

Dedicated corpus tests cover workflows, tools, governance, authorization, approvals, runtime state/results, durable checkpoints, traces, audit, model requests/results, agent decisions, adapter manifests, evaluation results, and project manifests, plus canonical JSON, workflow fingerprints, and approval fingerprints. They record Zod 3 acceptance/rejection, unknown-field rejection, union/refinement behavior, and that issue-message wording is not the public diagnostic contract. All corpus tests passed as part of `pnpm check` (3,071 tests).

## 11. Final dependency graph

Unchanged from 32A for validation: direct Zod 3.25.76 on canonical packages; lockfile also contains transitive Zod 4.6.6. AI SDK 6.0.220, provider-utils 4.0.36, MCP SDK 1.32.0. No blanket override. Distributed Zod remains unpatched.

## 12. Resource-boundary coverage

`isJsonSafe` now lives in `@aao/contracts` and is reused by runtime, workflow-dsl, evaluation sources, company manifests, MCP wire JSON (plus sparse-array checks), inspection projections, project manifests, and execution-history parse. Bounds include JSON arrays 100,000, workflow 512/2048/256/1 MiB, diagnostics 32, eval source 1 MiB, execution history 10,000. Oversized collections fail closed without silent truncation. Cycles and accessors are rejected. Generic JSON bounds do not cover every Zod entry point or a compromised trusted host.

## 13. Isolation and concurrency evidence

Original document-integration fresh-process, static-boundary, concurrent extraction, secret-redaction, and evidence-stability tests remain. Added prototype-descriptor checks and negative cases that unexpected globals — including the Zod 4 names — still fail. Zod 3 concurrent parses do not mix company data. PDF worker isolation unchanged.

## 14. Governance regression results

`pnpm proof:security-hardening`: **77/77**. Approval fingerprints remain canonical over subject key order. Authorization envelopes still reject bypass fields.

## 15. Installed npm and pnpm consumer evidence

Bound to `def423abfd3574604ba9a7923b736317a6c97ec5`. `pnpm release:verify:sdk` returned `AAO_SDK_RELEASE_CANDIDATE_READY` (11/11), including independent npm and pnpm consumers. `pnpm proof:developer-experience` passed for both package managers. Both installed closures resolved `@aao/*@0.1.0-alpha.4`, Zod 3.25.76, AI SDK 6.0.220, provider-utils 4.0.36, and MCP SDK 1.32.0.

## 16. Before/after dependency audits

Workspace still contains `GHSA-mrhx-c7xc-m3w5` because Zod 3 is unchanged. Fresh installed npm and pnpm audits on `def423a` reported that unique high advisory only. Previously remediated MCP and provider-utils advisories remain absent. See [inventory 32B](../security/dependency-security-inventory-32b.md).

## 17. Remaining workspace and optional-integration risks

Development-tool advisories (Vite, undici, tinypool, and others listed in the 32A inventory) are not represented as a clean workspace bill. Optional live providers remain unverified.

## 18. Technical qualification results

| Gate | Result |
| --- | --- |
| `pnpm check` | PASS — 236 files, 3,071 tests, 35/35 evals, adapter PASS |
| `pnpm proof:security-hardening` | PASS — 77/77 |
| `pnpm --filter @aao/durability smoke` | PASS — `SPRINT_14_DURABLE_EXECUTION_SMOKE_OK` |
| `pnpm proof:document-intelligence` | PASS |
| Schema corpus / isolation / resource-boundary tests | PASS (included in `pnpm check`) |
| `pnpm release:verify:local-v1` | PASS — 27/27, `LOCAL_V1_READY` |
| `pnpm release:verify:sdk` | PASS — 11/11, `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm proof:developer-experience` | PASS — npm and pnpm |
| `pnpm release:verify:security` | BLOCKED — `SDK_SECURITY_BLOCKED`; unique advisory `GHSA-mrhx-c7xc-m3w5`; npm 18 high package-level records, pnpm 1 high; MCP and provider-utils GHSAs absent |

## 19. Security qualification result

**Blocked.** Fresh installed-runtime audits on `def423a` returned `SDK_SECURITY_BLOCKED`. The only unique residual advisory is `GHSA-mrhx-c7xc-m3w5` on Zod 3.25.76. Previously remediated MCP (`GHSA-22jm-h49p-29qw`) and provider-utils (`GHSA-866g-f22w-33x8`) advisories were absent. Technical qualification cannot override this.

## 20. SDK candidate version

`0.1.0-alpha.4`. Schema bounds and JSON-safety exports change distributed contents. `alpha.3` remains historical. Source `package.json` versions stay `0.0.0`.

## 21. Documentation changes

ADR-039 pointer; proposed ADR-040; ADR-028 isolation reaffirmation; SDK distribution/versioning/installation; capability inventory; limitations; SECURITY.md; roadmap; 32B inventory; this record.

## 22. Acceptance criteria matrix

| Criterion | Status |
| --- | --- |
| Starting revision verified | verified |
| Global conflict reproduced | verified |
| Upstream Zod behavior documented | verified |
| Defensible architecture selected | verified (stay on Zod 3; B proposed) |
| Changed isolation invariant approved | **blocked** — ADR-040 awaiting maintainers |
| Host-environment protections enforced | verified (live test unchanged) |
| Cross-application interference tests | verified (Zod 3 + Zod 4 threat subprocess) |
| Schema corpus | verified on Zod 3 |
| Approval/workflow fingerprints | verified |
| Distributed validation patched | **blocked** |
| Both consumer closures pass security audits | **blocked** (expected until migration) |
| Trust-boundary review | verified (mitigated, not advisory-closed) |
| Governance intact | verified |
| Document extraction / worker isolation | verified |
| SDK / DX / Local V1 | verified on `def423a` |
| SDK security gate PASS | **blocked** |
| No unauthorized publication | verified |

## 23. Decisions made without explicit guidance

Moved `isJsonSafe` into `@aao/contracts` so workflow-dsl can reuse it without depending on runtime. Kept MCP sparse-array rejection in addition to `isJsonSafe`. Role/rule permission-class lists use a 64-entry DoS cap so invalid extras still report per-element paths; the unique canonical set stays max 5. Bumped to `alpha.4` because distributed schema bounds changed.

## 24. Remaining publication prerequisites

ADR-040 was later accepted and the patched closure is recorded in [sprint-32b-option-b.md](sprint-32b-option-b.md). Remaining publication prerequisites: `@aao` npm scope control and separate human publication authorization.

## 25. Branch, SHA, worktree, local commits

Branch: `sprint-32b-zod-isolation-resolution`. Not pushed. Qualifying source commit for SHA-bound gates: `def423abfd3574604ba9a7923b736317a6c97ec5`. Local commits: `dc6c86d` bounds, `7fbdf1f` tests, `def423a` docs/alpha.4. A later docs-only commit may record these results; it does not replace `def423a` as the packed-artifact identity.

## 26. Recommended Sprint 33 scope

Do not treat Zod as closed. If ADR-040 is approved, migrate, keep the narrow exception test, requalify security, then proceed with durable Framework API and persistent Approvals. If rejected, plan Option D or an upstream Zod fix that avoids `globalThis`.

## Capability classification

| Item | Classification |
| --- | --- |
| Zod 3 canonical schemas | verified |
| Schema compatibility corpus | verified (Zod 3 baseline) |
| Resource bounds / `isJsonSafe` | mitigated (not advisory-closed) |
| Document isolation contract | verified (unchanged live invariant) |
| Zod 4 migration | deferred / blocked on ADR-040 |
| SDK security gate | blocked |
| Publication | blocked |
