import { z } from "zod";
import type { Principal } from "@aao/contracts";
import type { DurableBackend } from "./backend.js";

/**
 * Tenants, members, and credentials of a hosted installation (ADR-052). Like
 * `DurableBackend`, this is a storage-neutral contract. Who may do what is
 * decided by the control plane and by Governance, never by the store.
 */

/** Also the value that row-level security compares. It is safe in a path and in an identifier. */
export const TenantIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(63);
/** The tenant of a single-operator installation. A hosted installation refuses this name. */
export const LOCAL_TENANT = "default";

export const MEMBER_ROLES = ["viewer", "requester", "reviewer", "admin"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** A person who signed in to this tenant at least once. Their roles are those of the last sign-in. */
export interface TenantMember {
  readonly actorId: string;
  readonly roles: readonly MemberRole[];
  readonly status: "active" | "disabled";
  readonly displayName?: string;
  readonly email?: string;
  readonly lastSignInAt: string;
}

/** What may be shown about a key. The secret exists only in the answer that created it. */
export interface ApiKeyRecord {
  readonly keyId: string;
  readonly name: string;
  readonly role: "requester";
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string;
}

/** Someone a Run involves, with the roles that count for Governance. Only active people and keys that were not revoked. */
export interface TenantParticipant {
  readonly principal: Principal;
  readonly roles: readonly ("requester" | "reviewer")[];
  /** For a key: the person who created it. They may not approve what the key started. */
  readonly createdBy?: string;
}

export interface TenantDirectory {
  /** Records a verified sign-in and opens a session. `undefined` means that the member is disabled. */
  signIn(member: { actorId: string; roles: readonly MemberRole[]; displayName?: string; email?: string }, session: { idHash: string; expiresAt: number }): Promise<TenantMember | undefined>;
  /** The active member behind an open session, with their current roles. */
  session(idHash: string): Promise<{ member: TenantMember; expiresAt: number } | undefined>;
  endSession(idHash: string): Promise<void>;
  members(): Promise<readonly TenantMember[]>;
  /** Disabling also ends the member's sessions. `false` means that there is no such member. */
  setMemberStatus(actorId: string, status: TenantMember["status"], changedBy: string): Promise<boolean>;
  participants(actorIds: readonly string[]): Promise<readonly TenantParticipant[]>;
  createApiKey(key: { keyId: string; secretHash: string; name: string; createdBy: string; expiresAt?: number }): Promise<ApiKeyRecord>;
  /** The stored hash and whether the key is usable now. The caller compares the hash. */
  apiKey(keyId: string): Promise<{ record: ApiKeyRecord; secretHash: string; usable: boolean } | undefined>;
  apiKeys(): Promise<readonly ApiKeyRecord[]>;
  revokeApiKey(keyId: string, revokedBy: string): Promise<boolean>;
}

/** Sign-ins that are still at the identity provider. They belong to no tenant yet. */
export interface LoginAttempts {
  begin(attempt: { idHash: string; data: Record<string, string>; expiresAt: number }): Promise<void>;
  /** Returns the attempt and removes it, so that it can be answered only once. */
  take(idHash: string): Promise<Record<string, string> | undefined>;
}

export interface TenantScope {
  readonly tenantId: string;
  readonly backend: DurableBackend;
  readonly directory: TenantDirectory;
}

/** One database that keeps several tenants apart. */
export interface TenancyBackend {
  readonly kind: string;
  readonly logins: LoginAttempts;
  /** Everything reached through the result belongs to this tenant. Asking twice returns the same scope. */
  forTenant(tenantId: string): TenantScope;
  /** Rejects if the schema is wrong, or if the database role could read across tenants. */
  check(): Promise<void>;
  close(): Promise<void>;
}
