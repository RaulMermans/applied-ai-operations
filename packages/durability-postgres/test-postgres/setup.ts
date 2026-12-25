import { randomBytes } from "node:crypto";
import type { TestProject } from "vitest/node";
import { createPool, migrate } from "../src/index.js";

declare module "vitest" {
  export interface ProvidedContext { databaseUrl: string }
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
  await pool.end();
  project.provide("databaseUrl", url.href);
  return async () => {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  };
}
