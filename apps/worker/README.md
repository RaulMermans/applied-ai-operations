# @aao/worker

The AAO worker process. It claims durable jobs from a project's shared backend and runs them. Several workers can run side by side. If one stops, another takes over from the last saved step ([ADR-051](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/decisions/ADR-051-durable-multi-worker-runtime.md)).

It loads the requester host of one project, which is project code that you must trust. The host must return a `durability` backend, for example from `@aao/durability-postgres`. A worker never approves anything.

It acts for the requester stored with each Run and signs its own steps as `worker:<id>`. With `AAO_AUTH_MODE=hosted-oidc` and `AAO_HOSTED_CONFIG`, one worker serves every tenant of the installation in turn ([guide](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/guides/hosted-installation.md)).

```bash
AAO_PROJECT_ROOT=/path/to/project AAO_DATABASE_URL=postgres://… aao-worker
```

| Variable | Default | Meaning |
|---|---|---|
| `AAO_PROJECT_ROOT` | none | The project to run. Without it, the worker stays idle. |
| `AAO_WORKER_ID` | generated | The name in Audit and Studio. Give every process its own. |
| `AAO_WORKER_CONCURRENCY` | 4 | Jobs at the same time. |
| `AAO_WORKER_POLL_MS` | 500 | Pause between looks at the queue. |
| `AAO_WORKER_LEASE_MS` | 30000 | How long a silent worker keeps its job. |
| `AAO_WORKER_HEARTBEAT_MS` | 10000 | At most half the lease. |
| `AAO_WORKER_SHUTDOWN_MS` | 25000 | How long SIGTERM waits for running jobs before it gives them back. |
| `AAO_WORKER_MAX_RETRIES` | 5 | Automatic retries after a transient error, 0 to 5. |
| `AAO_WORKER_RETRY_BASE_MS`, `AAO_WORKER_RETRY_MAX_MS` | 2000, 60000 | Backoff between retries. |
| `AAO_WORKER_HEALTH_PORT`, `AAO_WORKER_HEALTH_HOST` | off, 127.0.0.1 | Serves `/livez` and `/readyz` once a project is loaded. |
