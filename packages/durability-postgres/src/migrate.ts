import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import pg from "pg";
import { DurabilityError } from "@aao/durability";

export interface Migration { version: number; name: string; checksum: string; sql: string }

const DIRECTORY = fileURLToPath(new URL("../migrations/", import.meta.url));
/** Serializes concurrent migrators. Any fixed number works; this one is "aao" in ASCII. */
const MIGRATION_LOCK = 0x61616f;

/** The packaged migrations: `NNNN_name.sql`, numbered from 1 without gaps. */
export function loadMigrations(directory = DIRECTORY): Migration[] {
  return readdirSync(directory).filter((file) => file.endsWith(".sql")).sort().map((file, index) => {
    const match = /^([0-9]{4})_([a-z0-9_]+)\.sql$/.exec(file);
    if (!match || Number(match[1]) !== index + 1) throw new Error(`Migration ${file} breaks the numbering.`);
    const sql = readFileSync(`${directory}/${file}`, "utf8");
    return { version: index + 1, name: match[2]!, checksum: createHash("sha256").update(sql).digest("hex"), sql };
  });
}

async function applied(client: Pick<PoolClient, "query">): Promise<{ version: number; checksum: string }[]> {
  const { rows: [table] } = await client.query<{ present: boolean }>("SELECT to_regclass('aao.schema_migrations') IS NOT NULL AS present");
  if (!table!.present) return [];
  return (await client.query<{ version: number; checksum: string }>("SELECT version, checksum FROM aao.schema_migrations ORDER BY version")).rows;
}

function assertPrefix(done: readonly { version: number; checksum: string }[], migrations: readonly Migration[]): void {
  for (const [index, row] of done.entries()) {
    const expected = migrations[index];
    if (!expected) throw new Error(`The database is at schema version ${row.version}, which is newer than this AAO version.`);
    if (row.version !== expected.version || row.checksum !== expected.checksum) throw new Error(`Migration ${expected.version} differs from the one that was applied.`);
  }
}

/** Applies what is missing, each migration in its own transaction. Running it again changes nothing. */
export async function migrate(pool: Pool, migrations = loadMigrations()): Promise<{ applied: number[]; version: number }> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    const done = await applied(client);
    assertPrefix(done, migrations);
    const added: number[] = [];
    for (const migration of migrations.slice(done.length)) {
      await client.query("BEGIN");
      try {
        await client.query("CREATE SCHEMA IF NOT EXISTS aao");
        await client.query("CREATE TABLE IF NOT EXISTS aao.schema_migrations (version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
        await client.query(migration.sql);
        await client.query("INSERT INTO aao.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [migration.version, migration.name, migration.checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      added.push(migration.version);
    }
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]);
    return { applied: added, version: migrations.length };
  } catch (error) {
    // Closing the connection also drops the advisory lock.
    broken = error as Error;
    throw error;
  } finally {
    client.release(broken);
  }
}

/** Fails closed unless the database has exactly the schema this version expects. */
export async function assertSchema(pool: Pool, migrations = loadMigrations()): Promise<void> {
  let done;
  try { done = await applied(pool as unknown as PoolClient); } catch { throw new DurabilityError("DURABILITY_IO_FAILED"); }
  assertPrefix(done, migrations);
  if (done.length !== migrations.length) throw new Error(`The database is at schema version ${done.length}, but AAO needs ${migrations.length}. Run \`aao-postgres migrate\`.`);
}

/** Tables whose rows expire or end, so the runtime may remove them. Everything else can only be added or updated. */
const REMOVABLE = ["remote_tokens", "sessions", "login_attempts"];

/**
 * Gives the runtime role what AAO needs and nothing that changes the schema.
 * The role must exist. Run it again after each migration: new tables are not included.
 */
export async function grantRuntime(pool: Pool, role: string): Promise<void> {
  const name = pg.escapeIdentifier(role);
  await assertSchema(pool);
  await pool.query(`GRANT USAGE ON SCHEMA aao TO ${name}`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA aao TO ${name}`);
  await pool.query(`REVOKE INSERT, UPDATE ON aao.schema_migrations FROM ${name}`);
  await pool.query(`GRANT DELETE ON ${REMOVABLE.map((table) => `aao.${table}`).join(", ")} TO ${name}`);
}
