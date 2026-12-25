#!/usr/bin/env node
import { createPool } from "./database.js";
import { assertSchema, migrate } from "./migrate.js";

const command = process.argv[2];
const url = process.env.AAO_DATABASE_URL;
if ((command !== "migrate" && command !== "status") || !url) {
  process.stderr.write("Usage: AAO_DATABASE_URL=postgres://... aao-postgres <migrate|status>\n");
  process.exit(2);
}
const pool = createPool({ connectionString: url, poolSize: 1 });
try {
  if (command === "migrate") {
    const result = await migrate(pool);
    process.stdout.write(`AAO_SCHEMA_VERSION=${result.version} applied=${result.applied.join(",") || "none"}\n`);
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
