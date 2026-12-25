import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Principal } from "@aao/contracts";
import { TenantIdSchema, type ApiKeyRecord, type TenantDirectory } from "@aao/durability";
import { apiKeyActorId } from "@aao/durability-postgres";

/**
 * Keys for programs (ADR-052): `aaok.<tenant>.<key ID>.<secret>`. A key is a
 * service with the requester role of one tenant. It can never approve,
 * whatever the project's policy says, because no approval route accepts one.
 */
const PREFIX = "aaok";
const MAX_LENGTH = 256;
const secretHash = (secret: string) => createHash("sha256").update(secret).digest("hex");

export interface AuthenticatedKey { readonly tenantId: string; readonly principal: Principal; readonly record: ApiKeyRecord }

/** The full key is in this answer only. The store keeps a hash of 32 random bytes, which needs no slow hash. */
export async function issueApiKey(tenantId: string, directory: TenantDirectory, options: { name: string; createdBy: string; expiresAt?: number }): Promise<{ key: string; record: ApiKeyRecord }> {
  const [keyId, secret] = [randomBytes(8).toString("hex"), randomBytes(32).toString("base64url")];
  const record = await directory.createApiKey({ keyId, secretHash: secretHash(secret), ...options });
  return { key: `${PREFIX}.${tenantId}.${keyId}.${secret}`, record };
}

/** The part of a key that is safe to show and enough to recognise it. */
export const keyPrefix = (tenantId: string, keyId: string): string => `${PREFIX}.${tenantId}.${keyId}`;

export async function authenticateApiKey(authorization: string | undefined, directoryOf: (tenantId: string) => TenantDirectory | undefined): Promise<AuthenticatedKey | undefined> {
  const value = /^Bearer ([\w.-]+)$/.exec(authorization ?? "")?.[1];
  if (!value || value.length > MAX_LENGTH) return undefined;
  const [prefix, tenantId, keyId, secret, ...rest] = value.split(".");
  if (prefix !== PREFIX || !tenantId || !keyId || !secret || rest.length > 0 || !/^[a-f0-9]{16}$/.test(keyId) || !TenantIdSchema.safeParse(tenantId).success) return undefined;
  const stored = await directoryOf(tenantId)?.apiKey(keyId);
  // Compared for an unknown key too, so the time it takes does not tell which key IDs exist.
  const matches = timingSafeEqual(Buffer.from(secretHash(secret), "hex"), Buffer.from(stored?.secretHash ?? "0".repeat(64), "hex"));
  return stored && matches && stored.usable ? { tenantId, principal: { id: apiKeyActorId(keyId), type: "service" }, record: stored.record } : undefined;
}
