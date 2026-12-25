import type { Pool } from "pg";
import { DurabilityError, LOCAL_TENANT, TenantIdSchema, type ApiKeyRecord, type LoginAttempts, type MemberRole, type TenancyBackend, type TenantDirectory, type TenantMember, type TenantParticipant, type TenantScope } from "@aao/durability";
import { backendOn, type PostgresBackendOptions } from "./backend.js";
import { createDatabase, createPool, sqlStateOf, type Database, type Tx } from "./database.js";
import { assertSchema } from "./migrate.js";

interface MemberRow { actor_id: string; roles: MemberRole[]; status: "active" | "disabled"; display_name: string | null; email: string | null; last_sign_in_at: Date }
interface KeyRow { key_id: string; secret_hash: string; name: string; role: "requester"; created_by: string; created_at: Date; expires_at: Date | null; revoked_at: Date | null; usable: boolean }

const memberOf = (row: MemberRow): TenantMember => ({
  actorId: row.actor_id, roles: row.roles, status: row.status, lastSignInAt: row.last_sign_in_at.toISOString(),
  ...(row.display_name ? { displayName: row.display_name } : {}), ...(row.email ? { email: row.email } : {}),
});
const keyOf = (row: KeyRow): ApiKeyRecord => ({
  keyId: row.key_id, name: row.name, role: row.role, createdBy: row.created_by, createdAt: row.created_at.toISOString(),
  ...(row.expires_at ? { expiresAt: row.expires_at.toISOString() } : {}), ...(row.revoked_at ? { revokedAt: row.revoked_at.toISOString() } : {}),
});
/** The principal of an API key. Governance and Audit see it as a service, never as a person. */
export const apiKeyActorId = (keyId: string): string => `apikey.${keyId}`;

const MEMBER = "actor_id, roles, status, display_name, email, last_sign_in_at";
const KEY = "key_id, secret_hash, name, role, created_by, created_at, expires_at, revoked_at, revoked_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp()) AS usable";
const OWN = "tenant_id = $1 AND project_id = $2";

function createDirectory(database: Database): TenantDirectory {
  const { tenantId, projectId } = database;
  const own = [tenantId, projectId];
  const read = () => database.read();
  const record = (tx: Tx, type: string, actorId: string, subjectId: string) =>
    tx.query("INSERT INTO aao.admin_events (tenant_id, project_id, type, actor_id, subject_id) VALUES ($1, $2, $3, $4, $5)", [...own, type, actorId, subjectId]);
  return Object.freeze<TenantDirectory>({
    signIn: (member, session) => database.transaction(async (tx) => {
      const { rows: [row] } = await tx.query<MemberRow>(`INSERT INTO aao.members (tenant_id, project_id, actor_id, roles, display_name, email) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (tenant_id, project_id, actor_id) DO UPDATE SET roles = EXCLUDED.roles, display_name = EXCLUDED.display_name, email = EXCLUDED.email, last_sign_in_at = clock_timestamp()
        RETURNING ${MEMBER}`, [...own, member.actorId, member.roles, member.displayName ?? null, member.email ?? null]);
      if (row!.status !== "active") return undefined;
      await tx.query(`DELETE FROM aao.sessions WHERE ${OWN} AND expires_at <= clock_timestamp()`, own);
      await tx.query("INSERT INTO aao.sessions (tenant_id, project_id, id_hash, actor_id, expires_at) VALUES ($1, $2, $3, $4, to_timestamp($5::double precision / 1000))", [...own, session.idHash, member.actorId, session.expiresAt]);
      return memberOf(row!);
    }),
    async session(idHash) {
      const { rows: [row] } = await read().query<MemberRow & { expires_at: Date }>(`SELECT ${MEMBER}, expires_at FROM aao.sessions JOIN aao.members USING (tenant_id, project_id, actor_id)
        WHERE ${OWN} AND id_hash = $3 AND expires_at > clock_timestamp() AND status = 'active'`, [...own, idHash]);
      return row ? { member: memberOf(row), expiresAt: row.expires_at.getTime() } : undefined;
    },
    async endSession(idHash) { await read().query(`DELETE FROM aao.sessions WHERE ${OWN} AND id_hash = $3`, [...own, idHash]); },
    members: async () => (await read().query<MemberRow>(`SELECT ${MEMBER} FROM aao.members WHERE ${OWN} ORDER BY actor_id`, own)).rows.map(memberOf),
    setMemberStatus: (actorId, status, changedBy) => database.transaction(async (tx) => {
      const { rowCount } = await tx.query(`UPDATE aao.members SET status = $4 WHERE ${OWN} AND actor_id = $3 AND status <> $4`, [...own, actorId, status]);
      if (rowCount !== 1) return (await tx.query(`SELECT 1 FROM aao.members WHERE ${OWN} AND actor_id = $3`, [...own, actorId])).rowCount === 1;
      if (status === "disabled") await tx.query(`DELETE FROM aao.sessions WHERE ${OWN} AND actor_id = $3`, [...own, actorId]);
      await record(tx, `member.${status === "disabled" ? "disabled" : "enabled"}`, changedBy, actorId);
      return true;
    }),
    participants: (actorIds) => database.transaction(async (tx) => {
      const { rows: people } = await tx.query<MemberRow>(`SELECT ${MEMBER} FROM aao.members WHERE ${OWN} AND status = 'active' AND actor_id = ANY($3)`, [...own, actorIds]);
      // An expired key can start nothing new, but its Runs go on. Revoking it stops them.
      const { rows: keys } = await tx.query<KeyRow>(`SELECT ${KEY} FROM aao.api_keys WHERE ${OWN} AND revoked_at IS NULL AND 'apikey.' || key_id = ANY($3)`, [...own, actorIds]);
      return [
        ...people.map((row): TenantParticipant => ({ principal: { id: row.actor_id, type: "user" }, roles: row.roles.filter((role) => role === "requester" || role === "reviewer") })),
        ...keys.map((row): TenantParticipant => ({ principal: { id: apiKeyActorId(row.key_id), type: "service" }, roles: [row.role], createdBy: row.created_by })),
      ];
    }),
    createApiKey: (key) => database.transaction(async (tx) => {
      const { rows: [row] } = await tx.query<KeyRow>(`INSERT INTO aao.api_keys (tenant_id, project_id, key_id, secret_hash, name, created_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, to_timestamp($7::double precision / 1000)) RETURNING ${KEY}`,
        [...own, key.keyId, key.secretHash, key.name, key.createdBy, key.expiresAt ?? null]);
      await record(tx, "api_key.created", key.createdBy, key.keyId);
      return keyOf(row!);
    }),
    async apiKey(keyId) {
      const { rows: [row] } = await read().query<KeyRow>(`SELECT ${KEY} FROM aao.api_keys WHERE ${OWN} AND key_id = $3`, [...own, keyId]);
      return row ? { record: keyOf(row), secretHash: row.secret_hash, usable: row.usable } : undefined;
    },
    apiKeys: async () => (await read().query<KeyRow>(`SELECT ${KEY} FROM aao.api_keys WHERE ${OWN} ORDER BY created_at DESC, key_id`, own)).rows.map(keyOf),
    revokeApiKey: (keyId, revokedBy) => database.transaction(async (tx) => {
      if ((await tx.query(`UPDATE aao.api_keys SET revoked_at = clock_timestamp() WHERE ${OWN} AND key_id = $3 AND revoked_at IS NULL`, [...own, keyId])).rowCount === 1) {
        await record(tx, "api_key.revoked", revokedBy, keyId);
        return true;
      }
      return (await tx.query(`SELECT 1 FROM aao.api_keys WHERE ${OWN} AND key_id = $3`, [...own, keyId])).rowCount === 1;
    }),
  });
}

/**
 * Row-level security does not bind a superuser, a role with BYPASSRLS, or a
 * role that can act as the owner and switch it off. A hosted process refuses
 * to run as one of them.
 */
export async function assertTenantIsolation(pool: Pool): Promise<void> {
  const { rows: [role] } = await pool.query<{ super: boolean; bypass: boolean; owns: boolean; open: string[] | null }>(`
    SELECT r.rolsuper AS super, r.rolbypassrls AS bypass,
      (SELECT bool_or(pg_has_role(current_user, c.relowner, 'MEMBER')) FROM pg_class c WHERE c.relnamespace = 'aao'::regnamespace AND c.relkind = 'r') AS owns,
      (SELECT array_agg(c.relname::text) FROM pg_class c WHERE c.relnamespace = 'aao'::regnamespace AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))) AS open
    FROM pg_roles r WHERE r.rolname = current_user`);
  if (!role || role.super || role.bypass || role.owns) throw new Error("Hosted mode needs a database role that is not a superuser, does not bypass row-level security, and does not own the AAO tables. Create one and run `aao-postgres grant <role>`.");
  if (role.open) throw new Error(`Row-level security is not enforced on: ${role.open.join(", ")}.`);
}

/** One Postgres database for several tenants (ADR-052). All tenants share one pool, and no connection keeps a tenant between transactions. */
export function createPostgresTenancy(options: PostgresBackendOptions): TenancyBackend {
  const { projectId, onDatabaseError = () => undefined } = options;
  const pool = createPool(options);
  const scopes = new Map<string, TenantScope>();
  const close = () => pool.end();
  const check = async () => {
    await assertSchema(pool);
    try { await assertTenantIsolation(pool); } catch (error) {
      if (error instanceof Error && !("code" in error)) throw error;
      onDatabaseError(sqlStateOf(error));
      throw new DurabilityError("DURABILITY_IO_FAILED");
    }
  };
  const query = async <R extends object>(text: string, values: unknown[]) => {
    try { return await pool.query<R>(text, values); } catch (error) {
      onDatabaseError(sqlStateOf(error));
      throw new DurabilityError("DURABILITY_IO_FAILED");
    }
  };
  const logins: LoginAttempts = Object.freeze({
    async begin({ idHash, data, expiresAt }: Parameters<LoginAttempts["begin"]>[0]) {
      await query("DELETE FROM aao.login_attempts WHERE project_id = $1 AND expires_at <= clock_timestamp()", [projectId]);
      await query("INSERT INTO aao.login_attempts (project_id, id_hash, data, expires_at) VALUES ($1, $2, $3, to_timestamp($4::double precision / 1000))", [projectId, idHash, JSON.stringify(data), expiresAt]);
    },
    take: async (idHash: string) => {
      const { rows: [row] } = await query<{ data: Record<string, string>; open: boolean }>("DELETE FROM aao.login_attempts WHERE project_id = $1 AND id_hash = $2 RETURNING data, expires_at > clock_timestamp() AS open", [projectId, idHash]);
      return row?.open ? row.data : undefined;
    },
  });
  return Object.freeze<TenancyBackend>({
    kind: "postgres",
    logins,
    forTenant(tenantId) {
      if (!TenantIdSchema.safeParse(tenantId).success || tenantId === LOCAL_TENANT) throw new DurabilityError("DURABILITY_INVALID_INPUT");
      const known = scopes.get(tenantId);
      if (known) return known;
      const database = createDatabase(pool, tenantId, projectId, onDatabaseError);
      // The pool belongs to all tenants, so one of them cannot close it.
      const scope: TenantScope = Object.freeze({ tenantId, backend: backendOn(database, { check, close: async () => undefined }), directory: createDirectory(database) });
      scopes.set(tenantId, scope);
      return scope;
    },
    check,
    close,
  });
}
