# Sprint 40 handoff

Record: [sprint-40-completion.md](sprint-40-completion.md). Nothing here authorizes a publish, tag or deployment.

## Before any release

- **Bump the version.** The candidate is still `0.1.0-alpha.9`, but the optional `@aao/control-plane` and `@aao/studio` archive contents changed in this sprint. Shipping them under the same version would give one version two contents. Advance `SDK_VERSION` in `scripts/sdk-package.mjs`, the pinned references in the installation guides, and [versioning.md](../../release/versioning.md) as one release set. No `packages/*` source changed.
- **Redeploy the hosted demo** if it should show this Studio. It runs an older image; nothing was deployed in this sprint.

## Why the `alpha.9` npm publish failed

Workflow run [49871365036](https://github.com/RaulMermans/applied-ai-operations/actions/runs/49871365036) on `a980e96` passed every qualification step, then stopped at the first package, `@applied-ai-operations/contracts`, with `npm error code EOTP`: "This operation requires a one-time password". It published 0 and skipped 0 packages, so no partial release exists from that run.

`NPM_ALPHA_TOKEN` authenticated, passed the `npm whoami` and organization role checks, and then met the account's two-factor requirement for writes, which CI cannot answer. The preflight cannot see this because it only performs reads.

Fix before the next attempt, one of:

1. npm trusted publishing (OIDC) for this workflow. This needs `id-token: write` and removes the stored token. Correction (Sprint 42): npm allows this only for a package that already exists, so it cannot do the first publish. See [sprint-42-handoff.md](sprint-42-handoff.md).
2. A granular access token limited to the `@applied-ai-operations` scope with "bypass 2FA" enabled.

## Sprint 41 insertion points

Nothing below is implemented. Locations were read at this commit.

### Runtime: Outbox

| Where | Why |
| --- | --- |
| `packages/contracts/src/external-action.ts`, `ExternalActionRecordSchema` | Already the write-ahead record: `intentStatus`, `providerInvocationState`, `outcome`, `operationIdentity`. An Outbox entry should reference it by `runId` + `toolExecutionId`, not copy it |
| `packages/framework/src/app.ts`, `resolveExternalExecution` | `persistIntent` → `persistInvocation` → `persistOutcome` is where intent becomes a provider call. A deferred dispatcher belongs between the first two and must re-run this admission: Approval binding, cancellation and `isOpenExternalPrior` |
| `packages/durability/src/store.ts`, `DurabilityStore` | Add optional methods, as `putExternalAction?` did, so existing stores stay valid. `putExternalAction` is not a claim: a dispatcher needs its own compare-and-set |
| `packages/durability/src/file-store.ts`, `.writer.lock` | Single writer per root. A separate dispatcher process cannot write while a host holds the lock; run it inside the owning host or design the hand-over first |
| `packages/tool-runtime/src/external-gate.ts` | Fail-closed handling of `unknown` and `effect_unconfirmed`. An Outbox must never retry past it |

### Runtime: Case Workspace

| Where | Why |
| --- | --- |
| `packages/contracts/src/` | A Case contract is AAO-owned and comes first. Reference Runs and Approvals by id |
| `packages/durability/src/inspection.ts`, `listDurableRuns` / `listDurableApprovals` | Existing bounded listings a Case projection can group. Run status stays authoritative here |

### Studio

| Where | Why |
| --- | --- |
| `apps/control-plane/src/studio/project-source.ts`, `StudioAggregation` | Add the read methods here; `demo-aggregation.ts` must implement them too |
| `apps/control-plane/src/studio/routes.ts` | Reads go through `read(...)`, writes only through `mutate("execute" \| "review", ...)`, which enforces session, CSRF and origin. The hosted demo must register no write |
| `apps/control-plane/src/studio/operations.ts`, `hostFor`, `requirePrincipal`, `withWriter` | Any new write must resolve its host and principal here and hold the writer |
| `apps/studio/src/App.tsx`, `Route`, `parseRoute`, `NAV` | New page registration |
| `apps/studio/src/RunEvidence.tsx` | Outbox state belongs beside "External actions" on the Run |
| `apps/studio/test/support.ts` | Typed fixtures and network stub for new page tests |

## `apps/reverse` extraction checklist

RE:VERSE is ready to leave in terms of code: its only AAO import is `canonicalJsonStringify` and `JsonValue` from the public `@aao/contracts`. It was not extracted. What still ties it to this repository:

- [ ] **Published dependency.** `package.json` uses `"@aao/contracts": "workspace:*"`. The package is not on npm. Either publish first and depend on `@applied-ai-operations/contracts`, or vendor a hashed tarball from `pnpm sdk:pack`.
- [ ] **Import name.** The public scope differs from `@aao`. Update `src/runner/rehearsal.ts` or use an npm alias.
- [ ] **Zod.** Keep it on the major that contracts uses (`^4.6.7`).
- [ ] **TypeScript.** `tsconfig.json` extends `../../tsconfig.base.json`. Inline those options.
- [ ] **Undeclared tools.** It relies on the root's `typescript`, `tsx`, `vitest` and `@types/node`. Declare them.
- [ ] **Unit tests.** `test:unit` runs with `--root ../..` and the root aliases. Give it its own `vitest.config.ts`.
- [ ] **Integration tests.** `vitest.integration.config.ts` aliases contracts to `../../packages/contracts/src`. Remove the alias.
- [ ] **Boundary test.** `test/rollbackproof.test.ts`, "AAO boundary", scans this repository's `packages` and `examples`. **Move it into AAO, do not delete it**: it stops Core from acquiring PostgreSQL, Forge or Testcontainers.
- [ ] **Forge.** `forge/` is already a standalone npm package; it needs its own install and Node 22 or 24.
- [ ] **CI.** Root `pnpm test` runs its unit tests today; the Docker suite runs nowhere in CI. The new repository needs both.
- [ ] **Docs.** Move `docs/initiatives/reverse-codegeist-2026.md` and ADR-037. Keep ADR-036 here as the boundary record and fix the relative links in its README and AGENTS file.
- [ ] **Rules and leftovers.** Its `AGENTS.md` adds to the root one; copy the rules it relies on. Afterwards remove its `.gitignore` entry and lockfile importer here.
- [ ] **Proof of done.** In a clean clone: install, typecheck, unit tests, Docker integration tests, and no path that leaves the repository.

## Carried over, not verified in this sprint

- Live EspoCRM and Ollama: `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`.
- Independent human onboarding. Automated consumer journeys are not that gate.
- Public npm publication.
