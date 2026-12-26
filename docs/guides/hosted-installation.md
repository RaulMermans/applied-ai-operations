# Run AAO for several people

This sets up hosted mode ([ADR-052](../decisions/ADR-052-hosted-auth-and-multi-tenancy.md)): sign-in with your identity provider, roles, and separate tenants. For one operator on one computer, use [local development](../engineering/local-development.md) instead.

You need Postgres 16, an OpenID Connect provider, and a proxy.

> **Before you open it to anyone**
>
> - **The proxy must end TLS and limit request rates.** AAO does neither.
> - **A role that you take away at the provider can stay valid for up to eight hours**, until the person's session ends. To stop someone now, [disable them in AAO](#stop-someone-now).
> - **Disabling an admin does not revoke the API keys they created.** Those keys belong to the organization and keep working. Revoke them too.

## 1. Prepare the database

Create a role that does not own the tables, then migrate with the owner and give that role its rights. For a later version, follow [Upgrade](#upgrade-to-a-new-version) instead.

```sql
CREATE ROLE aao_runtime LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS;
```

```sh
AAO_DATABASE_URL=postgres://owner:…@db/aao aao-postgres migrate
AAO_DATABASE_URL=postgres://owner:…@db/aao aao-postgres grant aao_runtime
```

## 2. Register AAO at the provider

- Redirect address: `https://your-address/auth/callback`
- Flow: authorization code with PKCE
- The ID token must contain one claim for the tenant and one for roles or groups

## 3. Write the configuration

Start from [`hosted.example.json`](../../examples/account-qualification/hosted.example.json). It maps claim values to tenants and roles. Wherever it needs a secret, it holds the **name** of an environment variable, never the value. Under `environment`, the left side is what the project reads, and the right side is your variable for that tenant. A claim name can be a path, such as `realm_access.roles`.

The project host must accept a context, so that it can act for the signed-in person. See `createTenantHost` in the [example](../../examples/account-qualification/src/host.ts). A host that names one fixed person is refused.

## 4. Start

Give the control plane and every worker the same variables:

| Variable | Meaning |
| --- | --- |
| `AAO_AUTH_MODE` | `hosted-oidc` |
| `AAO_HOSTED_CONFIG` | Path of the configuration file |
| `AAO_PROJECT_ROOT` | The project |
| `AAO_DATABASE_URL` | Connection of the runtime role, not the owner |
| `AAO_AUTH_SECRET` | Control plane only. At least 32 random bytes. A new value ends every session and link |
| the names in your file | The values themselves |

```sh
aao-hosted
```

```sh
aao-worker
```

In this repository, the first command is `node apps/control-plane/dist/hosted-oidc-server.js`. It listens on `AAO_CONTROL_PLANE_HOST` and `AAO_CONTROL_PLANE_PORT`. The proxy must pass the original `Host` header. A wrong setting stops the start and is named in the log, without its value. A refused sign-in is logged with a code only.

## 5. First use

1. Ask every reviewer to sign in once. Approval links go only to people AAO has seen.
2. An admin creates API keys under Settings. The key is shown once.
3. Someone in several tenants opens `/auth/login?tenant=<id>`.

A program starts a Run like this. The same `Idempotency-Key` returns the same Run:

```sh
curl -X POST https://your-address/api/v1/runs \
  -H "authorization: Bearer $AAO_API_KEY" -H "content-type: application/json" -H "idempotency-key: order-1" \
  -d '{"workflowId":"account-qualification-auto-resume","input":{"accountId":"acc001"}}'
```

`GET /api/v1/runs/<runId>` returns its status.

## Export corrections for tests

An edited or refused proposal can become a regression case ([ADR-053](../decisions/ADR-053-human-corrections-as-regression-cases.md)). The files hold the tenant's business data, so the export is off. Turn it on only after the tenant agreed:

```json
{ "id": "acme", "correctionsExport": true }
```

Then run the command with the same variables as the control plane:

```bash
aao-corrections export --project ./project --workflow issue-triage --tenant acme
```

Read every file before you share it. Redaction finds known forms of credentials and email addresses. It does not find names.

## Upgrade to a new version

Old and new versions must not use one database at the same time. AAO enforces this ([ADR-055](../decisions/ADR-055-store-version.md)): a process refuses to start on a database of another version, and the database refuses writes from a process that is still running the old one.

1. **Finish the waiting Runs** with the old version: approve or reject them. A waiting Run whose Workflow changed cannot continue afterwards.
2. **Let the workers finish.** Keep them running until no job is queued.
3. **Stop everything:** every control plane, then every worker, with `SIGTERM`.
4. **Back up the database.** There is no way back to the old version without it.
5. **Migrate and grant**, both as the owner, with the new version:

   ```sh
   AAO_DATABASE_URL=postgres://owner:…@db/aao aao-postgres migrate
   AAO_DATABASE_URL=postgres://owner:…@db/aao aao-postgres grant aao_runtime
   ```

6. **Start the new version.**

`migrate` changes nothing while a job is queued or running, and it names the Runs that are not finished. If you accept that some of them cannot continue, use `migrate --allow-waiting`.

| What you see | What to do |
| --- | --- |
| `startup_failed` … `schema version 2, but AAO needs 3` | The database is older. Do the steps above |
| `startup_failed` … `newer than` | This process is the old version. Start the new one |
| `Run aao-postgres grant <role>` | Step 5 is missing its second command |
| A worker stops with `DURABILITY_STORE_VERSION` | It was still running during the upgrade. Nothing it did afterwards was stored |

## Stop someone now

Disable the person under Settings. Their session ends, their links stop working, and their waiting Runs are parked instead of written. If they were an admin, revoke the keys they created as well.
