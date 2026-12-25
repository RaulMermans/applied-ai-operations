import { randomBytes } from "node:crypto";
import type { TestProject } from "vitest/node";
import { createPool, grantRuntime, migrate } from "../src/index.js";

declare module "vitest" {
  export interface ProvidedContext { databaseUrl: string; runtimeDatabaseUrl: string }
}

/** Creates one throwaway database for this test run and removes it afterwards. */
export default async function setup(project: TestProject) {
  const server = process.env.AAO_TEST_DATABASE_URL;
  if (!server) throw new Error("AAO_TEST_DATABASE_URL is required: a Postgres server where this suite may create and drop its own database.");
  const name = `aao_test_${randomBytes(6).toString("hex")}`;
  const admin = createPool({ connectionString: server, poolSize: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const pool = createPool({ connectionString: url.href, poolSize: 1 });
  await migrate(pool);
  // Hosted mode runs as this role. It is no superuser and owns nothing, so row-level security binds it.
  const password = randomBytes(16).toString("hex");
  await admin.query(`CREATE ROLE ${name} LOGIN PASSWORD '${password}'`);
  await grantRuntime(pool, name);
  await pool.end();
  project.provide("databaseUrl", url.href);
  url.username = name;
  url.password = password;
  project.provide("runtimeDatabaseUrl", url.href);
  return async () => {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE ${name}`);
    await admin.end();
  };
}
