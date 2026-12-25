# @aao/durability-postgres

An optional shared backend for AAO: Run state, Approvals, Audit, Trace, and a job queue in one Postgres database ([ADR-051](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/decisions/ADR-051-durable-multi-worker-runtime.md)). Local use of AAO does not need it.

Create the schema first, and again after every upgrade. Nothing else changes the schema, and AAO refuses to run on any other version of it.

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

Tested with Postgres 16. Every table has `project_id` and `tenant_id` columns, but there is no isolation between tenants yet.
