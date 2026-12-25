# Sprint 43 handoff

Record: [sprint-43-completion.md](sprint-43-completion.md). Nothing here authorizes a publish, tag, or deployment.

## Try it

```sh
pnpm stack:local
```

See [local development](../../engineering/local-development.md#run-several-workers-on-postgres). To see a takeover, start a Run, stop one worker with `kill -9` while it works, and watch the other one continue after the lease ends (30 seconds).

## Use it in a project

1. Run `aao-postgres migrate` before the first start and after each upgrade. Every process refuses another schema version.
2. Return `durability: createPostgresBackend(…)` from the project host. The [example](../../../examples/account-qualification/src/backend.ts) shows it.
3. Start Studio, then at least one worker. Without a worker, work stays queued.
4. Every external call must time out before the lease ends. The defaults are 15 seconds for EspoCRM and 30 for the lease.
5. Declare `providerIdempotency` honestly. It decides whether a worker may repeat an unclear write.

Do not run old and new AAO versions on one database.

## Sprint 44: hosted auth, OIDC, RBAC, and multi-tenancy

None of this is implemented.

| Where | What to do |
| --- | --- |
| `apps/control-plane/src/studio/session.ts` | OIDC login for Studio. Resolve the principal on the server, never from the request |
| `apps/control-plane/src/remote/service.ts`, `decide` | Require a signed-in subject that maps to `claims.reviewerId`. The link then selects the case and no longer proves the person |
| `aao.project.json`, `reviewEntry`, and the two hosts | One requester and one reviewer today, each with its own host. Replace them with identities and roles per tenant |
| `principalForRun` in the project host | **Do this first.** A worker acts as the one requester its host names. With several users, it must read the requester stored with the Run, or it would act as the wrong person |
| `DurableJobPayload` in `packages/durability/src/backend.ts` | A job names no person, on purpose. Keep it that way and read identity from the Run and the Approval |
| `packages/durability-postgres/migrations` | Add `0002`. `tenant_id` has the default `'default'`. Drop the default, put it in the keys, and enable row-level security |
| `createDatabase` in `packages/durability-postgres/src/database.ts` | Set the tenant for each transaction there, once. Plain reads use the pool directly, so they need a transaction too |
| `claim` in `packages/durability-postgres/src/queue.ts` | It selects by project. Decide whether a worker serves one tenant or many, and add fairness if many |
| `migrate` and the runtime | Use two database roles. The runtime role should not own the tables, because owners bypass row-level security |
| `apps/worker/src/health.ts` | No authentication. Keep it private, or on loopback as it is by default |

## Decide before hosting

- How long to keep finished jobs, Trace, and Audit. Checkpoints and evidence refuse deletion by design, so retention needs its own migration.
- Who looks at parked jobs. Studio shows them, but nothing sends an alert.
- Backups. Postgres is now the only copy of approvals and Audit in this mode.

## Still open from Sprint 42

The [Sprint 42 handoff](sprint-42-handoff.md) still applies: the live pilot on your machine, a real Slack approval, an independent reviewer, the release checklist, and the hosted demo redeploy. Two packages were added since: `@aao/durability-postgres` and `@aao/worker`. `pnpm studio:pack` packs and `release:verify:studio-security` audits them. `scripts/public-npm-package.mjs` holds them back, so the public set is still 20 packages. To publish them too, remove them from `NOT_PUBLIC`, allow their files there (the SQL migration and the command files), and change the two counts of 20 in the `public-npm-*` scripts.
