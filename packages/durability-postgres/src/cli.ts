#!/usr/bin/env node
import { createPool } from "./database.js";
import { assertSchema, grantRuntime, migrate } from "./migrate.js";

const [command, role, ...rest] = process.argv.slice(2);
const known = command === "migrate" ? role === undefined || role === "--allow-waiting" : command === "status" ? role === undefined : command === "grant" && role !== undefined;
const url = process.env.AAO_DATABASE_URL;
if (!known || rest.length > 0 || !url) {
  process.stderr.write("Usage: AAO_DATABASE_URL=postgres://... aao-postgres <migrate [--allow-waiting]|status|grant ROLE>\n");
  process.exit(2);
}
const pool = createPool({ connectionString: url, poolSize: 1 });
try {
  if (command === "migrate") {
    const result = await migrate(pool, undefined, { allowWaiting: role === "--allow-waiting" });
    process.stdout.write(`AAO_SCHEMA_VERSION=${result.version} applied=${result.applied.join(",") || "none"}\n`);
  } else if (command === "grant") {
    await grantRuntime(pool, role!);
    process.stdout.write("AAO_RUNTIME_ROLE_READY\n");
  } else {
    await assertSchema(pool);
    process.stdout.write("AAO_SCHEMA_READY\n");
  }
} catch (error) {
  // Driver messages can name the host or user, but never the password.
  process.stderr.write(`${error instanceof Error ? error.message : "Migration failed."}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
