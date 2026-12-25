# Sprint 44 — Hosted sign-in, roles, and tenant isolation

Baseline `e979c0c`. Qualified commit `e7ec0880134b1683abbe122e5183a8d2b2079e30`. This record was committed after it and changes documentation only. Next steps: [sprint-44-handoff.md](sprint-44-handoff.md). Design: [ADR-052](../../decisions/ADR-052-hosted-auth-and-multi-tenancy.md). Setup: [guide](../../guides/hosted-installation.md).

## Result

**Several people and several tenants can now share one AAO installation.** People sign in with OpenID Connect. Their verified claims decide tenant and roles. Every Run stores who asked for it, and that person can never approve it, on any path. Postgres separates the tenants a second time.

Local Studio and the public demo work as before, with no provider and no database.

**The limit to know:** sign-in was tested against a local provider double. No real provider, such as Okta or Entra ID, and no hosted deployment has been tried.

## The six attack suites

They run real control-plane and worker processes on Postgres 16.16, under a database role that row-level security binds. The identity provider, the CRMs, and the model are local doubles.

| Attack | What the tests show |
| --- | --- |
| Another tenant's identifiers | Every read and action answers 404 and shows nothing of the other tenant, with claimed headers too, while both tenants share pooled connections |
| Approving one's own Run | 403 for the requester in Studio's route, by edit, and by remote link, although they are a reviewer. A colleague approves, a worker resumes once, and Audit names all three |
| A link in the wrong hands | 401 without sign-in, 403 for another reviewer, the requester, or another tenant. The Approval stays pending, and the link still works for its owner |
| Forged sign-ins | 13 forged ID tokens are refused, among them another key, `alg: none`, HS256 with the public key, wrong issuer or audience, and expired. So are a wrong state, a replay, another browser's answer, and a wrong PKCE verifier. A rotated key works at once |
| Too much privilege | Each role does only its own work. Revoked, expired, changed, and foreign keys get 401. A key that names another person gets 403, and no approval route accepts a key |
| Shared workers | Twelve Runs of two tenants at once on two workers: each used its own CRM key, workspace, evidence, and requester |

In a real browser, these also worked: sign-in and return to the same page, tenant and role display, creating a key, and opening an approval link while signed out, signing in, and approving. That was a manual check with a script, not part of CI.

## Decisions that differ from the plan or need your attention

- **API keys have the requester role only.** The plan also named `viewer`. A key reads only the Runs it started, so a viewer key could read nothing.
- `jose` verifies ID tokens, not the option built into `openid-client`. That option can refuse a newly rotated key for up to a minute.
- Evaluations cannot be run from hosted Studio, because they use the server's own files.
- Sign-out ends the AAO session, not the provider's.

## Existing tests that changed

- The worker's unit tests pass a list of backends and the worker's identity, because the interface changed. One test for fairness between tenants is new.
- Two assertions became stricter: a resume names the requester, and on Postgres it names the worker.
- **The SIGTERM test waits for the worker to record the signal before it asks for readiness.** The first full run failed here. The test asked before the operating system had delivered the signal. The worker also had a small real gap: it could still answer "ready" if a stop began during its database check. That is fixed and has its own test.

No assertion was removed or relaxed.

## Verification on the qualified commit

| Command | Result |
| --- | --- |
| `pnpm check` (fresh clone, no database) | Pass: typecheck, lint, 3,428 tests in 271 files, `eval ci` PASS, `eval adapters` PASS |
| `pnpm test:postgres` (fresh clone, Postgres 16.16) | Pass: 93 tests in 11 files, with every Sprint 43 crash and contention test |
| `pnpm release:verify:sdk` | `AAO_SDK_RELEASE_CANDIDATE_READY` |
| `pnpm release:verify:security` | `SDK_SECURITY_PASS`, 0 advisories with npm and pnpm |
| `pnpm sdk:pack`, `pnpm studio:pack` (fresh clone) | Pass, four Studio archives |
| `pnpm proof:studio-install` (fresh clone) | `AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED`, `AAO_REMOTE_APPROVAL_CONSUMER_JOURNEY_VERIFIED` |
| `pnpm release:verify:studio-security` (fresh clone) | `AAO_STUDIO_SECURITY_PASS`, 0 advisories, now with `jose` and `openid-client` |
| `pnpm proof:account-qualification` (fresh clone) | `AAO_GOVERNED_BUSINESS_WORKFLOW_VERIFIED` (fixture) |
| `public-npm-package.mjs`, `public-npm-consumer.mjs` (nothing published) | `AAO_PUBLIC_NPM_CONSUMER_READY`, 20 packages |

The packed `aao-hosted` command was installed too. It starts only in hosted mode with a configuration. A local-only install contains neither `pg` nor the Postgres backend.

## Not verified

- A real identity provider, a managed Postgres, a TLS proxy, or a hosted deployment.
- The changed CI job on GitHub's servers, until the branch runs there.
- The demo's container image was not rebuilt. Its server was started directly and answered as before.
- Load, many tenants, or several control-plane processes at once.

## Limits

- No request limit is built in. A proxy must provide it.
- A role that the provider removes stays for at most eight hours. Disabling the person works at once.
- Disabling an admin does not revoke the keys they created.
- The control plane and the workers hold every tenant's credentials in one process.
- Runs and Approvals show person IDs, not names.
- Give the runtime role its rights again after every migration.
- Nothing was published, tagged, or deployed. The version is still `0.1.0-alpha.9`.
