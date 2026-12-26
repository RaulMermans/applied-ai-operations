import { randomBytes } from "node:crypto";
import type pg from "pg";
import { inject } from "vitest";
import { createPool } from "../src/index.js";

/** A database of its own, for tests that change its version or cut its connections. */
export async function withDatabase(work: (at: { url: string; pool: pg.Pool; role: string; runtimeUrl: string }) => Promise<void>): Promise<void> {
  const name = `aao_version_${randomBytes(4).toString("hex")}`;
  const databaseUrl = inject("databaseUrl");
  const sql = createPool({ connectionString: databaseUrl, poolSize: 1 });
  await sql.query(`CREATE DATABASE ${name}`);
  await sql.query(`CREATE ROLE ${name} LOGIN PASSWORD 'test-only'`);
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const runtime = new URL(url);
  [runtime.username, runtime.password] = [name, "test-only"];
  const pool = createPool({ connectionString: url.href, poolSize: 2 });
  try { await work({ url: url.href, pool, role: name, runtimeUrl: runtime.href }); } finally {
    await pool.end();
    await sql.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await sql.query(`DROP ROLE ${name}`);
    await sql.end();
  }
}
