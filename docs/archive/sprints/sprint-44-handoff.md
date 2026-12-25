# Sprint 44 handoff

Record: [sprint-44-completion.md](sprint-44-completion.md). Design: [ADR-052](../../decisions/ADR-052-hosted-auth-and-multi-tenancy.md). Nothing here authorizes a publish, tag, or deployment.

## Upgrade an existing Postgres installation

1. Stop the control plane and all workers. Do not run old and new versions on one database.
2. Run `aao-postgres migrate`. Existing rows stay in the tenant `default`, which local mode uses.
3. For hosted mode, follow the [guide](../../guides/hosted-installation.md). It starts with empty tenants. Runs from `default` are not moved.

## Before a first hosted deployment

- **Try your real provider.** Every test used a local double. Check that the ID token carries the tenant and role claims, and that the signing algorithm matches the configuration.
- Put a TLS proxy with a request limit in front. AAO has no limit of its own.
- Use the runtime role, not the owner. AAO refuses a role that bypasses row-level security.
- Set up backups and decide how long to keep Audit, Trace, and finished jobs. Nothing deletes them.
- Decide who looks at parked jobs. Nothing sends an alert.

## Sprint 45: second live Workflow, production connectors, and learning from edits

None of this is implemented.

| Where | What to do |
| --- | --- |
| `examples/account-qualification/src/host.ts`, `createTenantHost` | The pattern for a second Workflow. A host gets `principal`, `role`, `involves`, `environment`, and the tenant's backend. It must not read `process.env` |
| `examples/account-qualification/workflows` and `aao.project.json` | Register the second Workflow in the same project first. The worker, API, and Studio already take any Workflow ID |
| `packages/integration-espocrm` | The model for a new connector: explicit admission, a version check or idempotency key, and a read that proves the write. A connector without both parks unclear writes |
| `environment` in the hosted configuration | Connector credentials per tenant, as names of variables. For a connector with OAuth, each tenant needs a refreshable token, which needs an encrypted store. None exists yet |
| `examples/account-qualification/test/doubles.ts` and `apps/control-plane/test-postgres/hosted.ts` | Add a double for each new provider, then repeat the isolation test with two tenants and two keys |
| `approval.resolved` records with an edited payload ([ADR-048](../../decisions/ADR-048-edited-approvals.md)) | The source for an eval flywheel. The original, the edit, and the reason exist in the Approval record. Audit does not hold them, on purpose |
| `packages/evaluation` | Turn reviewed edits into dataset cases. **Decide first** whether a tenant agrees, how personal data is removed, and that one tenant's edits never reach another tenant's prompts or datasets |
| `apps/control-plane/src/studio/routes.ts`, evaluations | Running an evaluation is refused in hosted mode, because it uses the server's own files |

## Improvements that can wait

- Approvals and Runs show person IDs, not names. Admins see the names under Settings.
- The header still says "persisted local records" in hosted mode.
- Approval messages go to one webhook per tenant. Each reviewer's link needs that reviewer's sign-in, so a shared channel is safe, but direct messages would be nicer.
- `@aao/control-plane` in the public npm set names the Postgres package as an optional peer. That package is not public yet, so hosted mode needs a checkout or the packed archives.

The open items of the [Sprint 43 handoff](sprint-43-handoff.md) still apply.
