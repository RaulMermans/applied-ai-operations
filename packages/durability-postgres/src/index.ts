// @aao/durability-postgres — the optional shared backend for durable Runs
// (ADR-051): one Postgres database holds Run state, Approvals, Audit, Trace,
// and a leased job queue. It implements the ports of `@aao/durability` and
// `@aao/observability` and adds no meaning of its own. Local development and
// the hosted demo never load it.
export { createPostgresBackend, type PostgresBackendOptions } from "./backend.js";
export { WRONG_STORE_VERSION, createPool } from "./database.js";
export { apiKeyActorId, assertTenantIsolation, createPostgresTenancy } from "./tenancy.js";
export { assertSchema, grantRuntime, loadMigrations, migrate, type Migration } from "./migrate.js";
