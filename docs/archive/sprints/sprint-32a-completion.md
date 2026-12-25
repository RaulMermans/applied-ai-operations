# Sprint 32A security closure record

Status: **blocked**. Security closure is not complete and publication is unauthorized.

## Starting revision and baseline

The isolated branch `sprint-32a-security-closure` was created from fetched `origin/main` at `7cda269e34ca0c0db86057d90a240499bd28b636`. That merge contains Sprint 32 commit `5227d061909c2c87cc45202cafd0024ceb2f2090` and has no tree differences from it. The original Sprint 32 worktree was clean. Node 22.23.4 and pnpm 10.26.0 were used. The permission-adjusted baseline `pnpm check` passed 219 files, 3,021 tests, 35/35 Foundation Evals, and adapter conformance. The first sandboxed run failed subprocess and loopback tests with `EPERM`; no tests were weakened.

## Advisory inventory and decisions

The fresh pre-change workspace `pnpm audit` returned 50 package-level records: 3 critical, 8 high, 30 moderate, and 9 low, representing 42 unique advisories. This is the complete development workspace, not the installed SDK runtime. Direct AAO Zod 3.25.76 and transitive AI SDK provider-utils 3.0.12/4.0.0 were present. MCP SDK 1.32.0 remained installed. The current workspace audit after AI SDK 6.0.220 returned 48 records: 3 critical, 8 high, 30 moderate, and 7 low. `GHSA-866g-f22w-33x8` is absent from that workspace audit; `GHSA-mrhx-c7xc-m3w5` remains high. The complete [workspace inventory](../security/dependency-security-inventory-32a.md) lists all 42 advisory/package pairs. The installed npm and pnpm runtime audit and final committed qualification are recorded separately by the release commands and must not be inferred from these counts.

| Advisory | Dependency path and prerequisite | Decision |
| --- | --- | --- |
| `GHSA-mrhx-c7xc-m3w5` | Direct Zod 3 across canonical schemas; unbounded failing array validation can exhaust memory. | **Blocked.** Patched Zod 4.6.6/4.6.7 import side effects fail the unchanged global-isolation proof. Partial input bounds do not cover every Zod entry point. |
| `GHSA-866g-f22w-33x8` | Transitive provider-utils through the optional AI SDK model path; oversized remote response bodies. | AI SDK 6.0.220 resolves provider-utils 4.0.36 in the workspace; installed closure and live provider behavior require separate evidence. |
| `GHSA-22jm-h49p-29qw` | MCP HTTP experimental task store; AAO supports local stdio and has MCP SDK 1.32.0. | No longer present in the workspace audit; installed closure verification remains required. |

The workspace critical and other high findings are development or optional integration findings until their distribution reachability is separately established. They are not represented as a clean security bill for the SDK.

## Migration impact and compatibility

The active checkout contains 82 TypeScript files importing Zod in packages, apps, and examples, 371 `.strict()` uses, 28 `.superRefine()` uses, 15 `z.record()` uses, and 11 discriminated unions. The official Zod 4 guide identifies changed record arity and enum exhaustiveness, `z.unknown()`/`z.any()` required-field behavior, optional defaults, issue path types, internal discriminated-union types, and error formatting. The attempted migration exposed the internal type and path changes in AAO, the one-argument record in MCP, and changed model diagnostic text. The 219-file baseline suite is the pre-migration behavioral reference. A complete dedicated compatibility corpus and final post-migration proof remain outstanding.

## Partial changes

The branch updates all source-workspace AI SDK 6 references from 6.0.0 to 6.0.220 without forcing transitive overrides. The Framework's JSON-safety inspection now terminates on cycles, rejects accessors without calling them, and checks depth, value count, and aggregate text before serialization. Focused tests cover these behaviors. The source packages and CLI starter use the new synchronized candidate `0.1.0-alpha.3`; Sprint 32's `alpha.2` artifacts and verdict remain historical.

The new online `pnpm release:verify:security` command requires current technical SDK qualification, fresh npm and pnpm installed-runtime audits, matching runtime lock fingerprints, source and manifest identity, audit integrity, and no unresolved advisories. It writes ignored `docs/release/out/sdk-security.json` and raw audit evidence. Its verdicts are `SDK_SECURITY_PASS`, `SDK_SECURITY_BLOCKED`, and `SDK_SECURITY_NOT_VERIFIED`. It never publishes. The policy regression cases prove high and low findings block, and missing, stale, mismatched, failed, or undocumented-exception evidence fails closed. A focused regression also checks that pnpm peer suffixes do not corrupt installed package names and versions.

## Alpha.3 qualification evidence

The committed alpha.3 candidate passed `pnpm check` with 220 files and 3,029 tests, 35/35 Foundation Evals, and adapter conformance. The security proof passed 77/77 cases; the three-process durability smoke passed. Local V1 passed 27/27 gates and SDK qualification passed 11/11, including 17 packed artifacts and independent npm and pnpm consumers. The installed developer-experience proof passed for both package managers. Both installed closures resolved Zod 3.25.76, AI SDK 6.0.220, provider-utils 4.0.36, and MCP SDK 1.32.0. The fresh installed-runtime security gate returned `SDK_SECURITY_BLOCKED`: npm reported 18 high package-level records and pnpm one high advisory, both the same unique Zod GHSA. Neither installed audit reported the AI SDK provider-utils or MCP SDK advisory. These verdicts belong to the ignored Git-bound reports and must be rerun after any source change.

## Remaining work and publication prerequisites

Resolve the Zod global-isolation conflict without weakening the contract; complete the full schema corpus and boundary audit; requalify that future closure candidate through all Sprint 32A commands; inspect remaining advisories; and verify control of the `@aao` npm scope. Publication requires a separate human authorization. Sprint 33 may proceed on its durable Framework scope only after this security blocker is treated as an explicit release constraint.
