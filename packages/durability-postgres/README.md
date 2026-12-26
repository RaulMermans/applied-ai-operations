# @aao/durability-postgres

An optional shared backend for AAO: Run state, Approvals, Audit, Trace, and a job queue in one Postgres database ([ADR-051](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/decisions/ADR-051-durable-multi-worker-runtime.md)). Local use of AAO does not need it.

Create the schema first, and again after every upgrade. Nothing else changes the schema. AAO refuses to run on another version of it, and the database refuses writes from an older AAO that is still running ([ADR-055](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/decisions/ADR-055-store-version.md)).

```bash
AAO_DATABASE_URL=postgres://… aao-postgres migrate
```

Then return the backend from the project host:

```js
import { createAAO } from "@aao/framework";
import { createPostgresBackend } from "@aao/durability-postgres";

export function createProjectHost() {
  const durability = createPostgresBackend({ connectionString: process.env.AAO_DATABASE_URL, projectId: "my-project" });
  const app = createAAO({ /* governance, tools, … */ durability: { store: durability.store }, trace: durability.trace, audit: durability.audit });
  return { app, registrations: [/* … */], durability };
}
```

With this backend, Studio queues work and only `@aao/worker` processes execute it. `aao run` and `aao resume` need the file store and refuse to write here.

`createPostgresBackend` uses the tenant `default`, for one operator. A hosted installation uses `createPostgresTenancy`, which gives every tenant its own scope. Row-level security then separates tenants, and it binds only a role that neither owns the tables nor is a superuser. Give that role its rights after every migration:

```bash
AAO_DATABASE_URL=postgres://… aao-postgres grant aao_runtime
```

See the [hosted installation guide](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/guides/hosted-installation.md) and [ADR-052](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/decisions/ADR-052-hosted-auth-and-multi-tenancy.md). Tested with Postgres 16.
