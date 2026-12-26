import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import pg from "pg";
import { DurabilityError, STORE_VERSION, StoreVersionError, upgradeSteps, wrongStoreVersion } from "@aao/durability";
import { sqlStateOf } from "./database.js";

export interface Migration { version: number; name: string; checksum: string; sql: string }

const DIRECTORY = fileURLToPath(new URL("../migrations/", import.meta.url));
const MIGRATE = "aao-postgres migrate";
/** insufficient_privilege */
const NO_RIGHTS = "42501";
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
    if (!expected) throw new StoreVersionError(`The database is at schema version ${row.version}, which is newer than this AAO version. Stop this process and start the newer AAO.`);
    if (row.version !== expected.version || row.checksum !== expected.checksum) throw new StoreVersionError(`Migration ${expected.version} differs from the one that was applied.`);
  }
}

/** From this migration on, an upgrade needs a store that no process is working on (ADR-055). */
const FIRST_GUARDED_MIGRATION = 3;
const LISTED_RUNS = 10;

/**
 * Locks every table, which waits for the writes on their way, and refuses if
 * work is left. It runs in the transaction of a migration, so nothing can
 * start between the check and the change.
 */
async function assertDrained(client: PoolClient, allowWaiting: boolean): Promise<void> {
  const { rows: tables } = await client.query<{ name: string; forced: boolean }>("SELECT c.oid::regclass::text AS name, c.relforcerowsecurity AS forced FROM pg_class c WHERE c.relnamespace = 'aao'::regnamespace AND c.relkind = 'r' ORDER BY c.relname");
  await client.query(`LOCK TABLE ${tables.map((table) => table.name).join(", ")} IN ACCESS EXCLUSIVE MODE`);
  // Row-level security would show the owner an empty queue. The rules are back before this transaction ends, and nobody else can read until then.
  const forced = tables.filter((table) => table.forced).map((table) => table.name);
  for (const name of forced) await client.query(`ALTER TABLE ${name} NO FORCE ROW LEVEL SECURITY`);
  const { rows: jobs } = await client.query<{ run_id: string }>("SELECT run_id FROM aao.jobs WHERE state IN ('queued', 'leased') ORDER BY job_id");
  // A rejected Run keeps waiting until someone resumes it, and then it can only fail. Nothing is lost if nobody does.
  const { rows: runs } = await client.query<{ run_id: string }>(`SELECT run_id FROM (
      SELECT DISTINCT ON (tenant_id, project_id, run_id) tenant_id, project_id, run_id, checkpoint #>> '{executionSnapshot,run,status}' AS status, checkpoint #>> '{executionSnapshot,wait,referenceId}' AS approval_id
      FROM aao.checkpoints ORDER BY tenant_id, project_id, run_id, sequence DESC
    ) AS latest WHERE (status IS NULL OR status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED'))
      AND NOT EXISTS (SELECT 1 FROM aao.approvals a WHERE a.tenant_id = latest.tenant_id AND a.project_id = latest.project_id AND a.approval_id = latest.approval_id AND a.status = 'rejected' AND latest.status = 'WAITING_FOR_APPROVAL')
    ORDER BY run_id`);
  for (const name of forced) await client.query(`ALTER TABLE ${name} FORCE ROW LEVEL SECURITY`);
  const list = (rows: readonly { run_id: string }[]) => `${rows.slice(0, LISTED_RUNS).map((row) => row.run_id).join(", ")}${rows.length > LISTED_RUNS ? ", …" : ""}`;
  if (jobs.length > 0) throw new Error(`${jobs.length} jobs are queued or running (${list(jobs)}). Let the workers of the old version finish them, stop every AAO process, then migrate again. Nothing was changed.`);
  if (runs.length > 0 && !allowWaiting) throw new Error(`${runs.length} Runs are not finished (${list(runs)}). Decide them with the old version. Or run \`aao-postgres migrate --allow-waiting\`: a Run whose Workflow changed cannot continue afterwards. Nothing was changed.`);
}

/** Applies what is missing, each migration in its own transaction. Running it again changes nothing. */
export async function migrate(pool: Pool, migrations = loadMigrations(), { allowWaiting = false }: { allowWaiting?: boolean } = {}): Promise<{ applied: number[]; version: number }> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    const done = await applied(client);
    assertPrefix(done, migrations);
    const existing = done.length > 0;
    if (existing && migrations.slice(done.length).some((item) => item.version >= FIRST_GUARDED_MIGRATION)) {
      // Before the first migration of several, so that a refusal changes nothing at all.
      await client.query("BEGIN");
      try { await assertDrained(client, allowWaiting); } finally { await client.query("ROLLBACK"); }
    }
    const added: number[] = [];
    for (const migration of migrations.slice(done.length)) {
      await client.query("BEGIN");
      try {
        await client.query("CREATE SCHEMA IF NOT EXISTS aao");
        await client.query("CREATE TABLE IF NOT EXISTS aao.schema_migrations (version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())");
        if (existing && migration.version >= FIRST_GUARDED_MIGRATION) await assertDrained(client, allowWaiting);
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

/** Fails closed unless the database has exactly the schema and the store version that this AAO was built for. */
export async function assertSchema(pool: Pool, migrations = loadMigrations()): Promise<void> {
  let done;
  let found: number | undefined;
  try {
    done = await applied(pool as unknown as PoolClient);
    if (done.length >= FIRST_GUARDED_MIGRATION) found = (await pool.query<{ store_version: number }>("SELECT store_version FROM aao.store_meta")).rows[0]?.store_version;
  } catch (error) {
    if (sqlStateOf(error) === NO_RIGHTS) throw new Error("This database role may not read the AAO tables. Run `aao-postgres grant <role>` as their owner, also after every migration.", { cause: error });
    throw new DurabilityError("DURABILITY_IO_FAILED");
  }
  // A newer store names its own version. An older one is named by the missing migration below.
  if (found !== undefined && found !== STORE_VERSION) throw wrongStoreVersion(found, MIGRATE);
  assertPrefix(done, migrations);
  if (done.length !== migrations.length) throw new StoreVersionError(`The database is at schema version ${done.length}, but AAO needs ${migrations.length}. ${upgradeSteps(MIGRATE)}`);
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
  await pool.query(`REVOKE INSERT, UPDATE ON aao.schema_migrations, aao.store_meta FROM ${name}`);
  await pool.query(`GRANT DELETE ON ${REMOVABLE.map((table) => `aao.${table}`).join(", ")} TO ${name}`);
}
