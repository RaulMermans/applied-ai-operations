import type { DurableBackend } from "@aao/framework";

/**
 * The shared Postgres backend, or `undefined` for the local file store.
 * The package is optional: it is loaded only when `AAO_DATABASE_URL` is set.
 */
export async function sharedBackend(env: NodeJS.ProcessEnv = process.env): Promise<DurableBackend | undefined> {
  const connectionString = env.AAO_DATABASE_URL?.trim();
  if (!connectionString) return undefined;
  const optional: string = "@aao/durability-postgres";
  const { createPostgresBackend } = await import(optional) as { createPostgresBackend: (options: { connectionString: string; projectId: string }) => DurableBackend };
  return createPostgresBackend({ connectionString, projectId: env.AAO_DATABASE_PROJECT_ID?.trim() || "account-qualification" });
}
