# Sprint 32B Option B follow-up — patched Zod 4 under ADR-040

Status: **complete for the remaining Sprint 32B security gate**. Canonical Zod is 4.6.7. Isolation uses the accepted ADR-040 exception. Installed-runtime audits returned `SDK_SECURITY_PASS`. This does not publish the SDK.

Maintainer acceptance: Raul, 2026-12-04 Europe/Madrid (`entonces?` after offering to approve ADR-040).

## Decision

[ADR-040](../../decisions/ADR-040-proposed-zod-isolation-exception.md) is **accepted**. Canonical imports use `zod@^4.6.7`. The live document-integration proof allows only `__zod_globalConfig` and `__zod_globalRegistry` when they match the reviewed descriptors. Other new globals, wildcard `__zod_*` names, prototype mutation, `process.env` changes, and `z.config` / `globalRegistry` in `packages/*/src` remain forbidden. The Zod 3 compatibility subpath is not used.

## Qualification (source `cd3baa00a20717b9cd1a446c58bed1c8b2a5fabf`)

| Gate | Result |
| --- | --- |
| `pnpm check` | PASS — 236 files, 3071 tests, 35/35 evals, adapter PASS |
| `pnpm proof:security-hardening` | PASS — 77/77 |
| `pnpm --filter @aao/durability smoke` | PASS — `SPRINT_14_DURABLE_EXECUTION_SMOKE_OK` |
| `pnpm proof:document-intelligence` | PASS |
| `pnpm release:verify:local-v1` | PASS — 27/27 `LOCAL_V1_READY` |
| `pnpm release:verify:sdk` | PASS — 11/11 `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm proof:developer-experience` | PASS — npm and pnpm |
| `pnpm release:verify:security` | PASS — `SDK_SECURITY_PASS`; npm and pnpm 0 advisories; installed Zod 4.6.7; `GHSA-mrhx-c7xc-m3w5` absent |

SDK candidate: `0.1.0-alpha.5`. `alpha.4` remains the Zod-3 Sprint 32B identity.

## Markers

May emit: `AAO_SCHEMA_COMPATIBILITY_VERIFIED`, `SDK_SECURITY_PASS`, `LOCAL_V1_READY`, `AAO_SDK_RELEASE_CANDIDATE_READY`. Isolation is verified under ADR-040, not the original empty-`globalThis` contract.

Do not treat this as npm publication or as Sprint 32 product closure beyond the Zod advisory.
