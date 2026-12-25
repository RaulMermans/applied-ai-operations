import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { TenantIdSchema, type TenantDirectory, type TenantMember } from "@aao/durability";
import { parseCookie } from "../studio/session.js";
import type { VerifiedMembership } from "./rbac.js";

/** The longest a session lasts. Roles from the identity provider are at most this old. */
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_TTL_S = 10 * 60;

/** One operator secret, and one independent key for each use of it. */
export const deriveKey = (secret: string, purpose: string): string => Buffer.from(hkdfSync("sha256", secret, "aao.hosted.v1", purpose, 32)).toString("hex");

export interface HostedSession {
  readonly tenantId: string;
  readonly id: string;
  readonly member: TenantMember;
  readonly expiresAt: number;
  readonly csrfToken: string;
}
export interface SessionManager {
  /** Returns the cookie of a new session, or nothing if an admin disabled this member. */
  open(directory: TenantDirectory, membership: VerifiedMembership): Promise<string | undefined>;
  read(cookies: string | undefined, directoryOf: (tenantId: string) => TenantDirectory | undefined): Promise<HostedSession | undefined>;
  close(cookies: string | undefined, directoryOf: (tenantId: string) => TenantDirectory | undefined): Promise<void>;
  readonly cleared: string;
  loginCookie(attemptId: string): string;
  readonly loginCleared: string;
  loginAttempt(cookies: string | undefined): string | undefined;
}

/**
 * Browser sessions. The cookie holds the tenant and a random ID, signed. The
 * tenant in it only says where to look: the database row under that tenant is
 * what proves the session, and it holds no more than a hash of the ID.
 */
export function createSessionManager({ secret, publicOrigin, now = Date.now }: { secret: string; publicOrigin: string; now?: () => number }): SessionManager {
  const secure = new URL(publicOrigin).protocol === "https:";
  const [sessionCookie, loginCookie] = secure ? ["__Host-aao_session", "__Host-aao_login"] : ["aao_session", "aao_login"];
  const [cookieKey, csrfKey] = [deriveKey(secret, "session-cookie"), deriveKey(secret, "session-csrf")];
  const sign = (key: string, value: string) => createHmac("sha256", key).update(value).digest();
  const idHash = (id: string) => createHash("sha256").update(id).digest("hex");
  const cookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

  const parse = (cookies: string | undefined): { tenantId: string; id: string } | undefined => {
    const parts = parseCookie(cookies, sessionCookie!)?.split(".");
    if (parts?.length !== 3) return undefined;
    const [tenantId, id, signature] = parts as [string, string, string];
    const [given, expected] = [Buffer.from(signature, "base64url"), sign(cookieKey, `${tenantId}.${id}`)];
    return given.length === expected.length && timingSafeEqual(given, expected) && TenantIdSchema.safeParse(tenantId).success ? { tenantId, id } : undefined;
  };

  return {
    async open(directory, { tenant, actorId, roles, displayName, email }) {
      const id = randomBytes(32).toString("base64url");
      const member = await directory.signIn({ actorId, roles, ...(displayName ? { displayName } : {}), ...(email ? { email } : {}) }, { idHash: idHash(id), expiresAt: now() + SESSION_TTL_MS });
      return member ? cookie(sessionCookie!, `${tenant.id}.${id}.${sign(cookieKey, `${tenant.id}.${id}`).toString("base64url")}`, SESSION_TTL_MS / 1000) : undefined;
    },
    async read(cookies, directoryOf) {
      const found = parse(cookies);
      const stored = found && await directoryOf(found.tenantId)?.session(idHash(found.id));
      return stored ? { ...found, ...stored, csrfToken: sign(csrfKey, found.id).toString("hex") } : undefined;
    },
    async close(cookies, directoryOf) {
      const found = parse(cookies);
      if (found) await directoryOf(found.tenantId)?.endSession(idHash(found.id));
    },
    cleared: cookie(sessionCookie!, "", 0),
    loginCookie: (attemptId) => cookie(loginCookie!, attemptId, LOGIN_TTL_S),
    loginCleared: cookie(loginCookie!, "", 0),
    loginAttempt: (cookies) => parseCookie(cookies, loginCookie!) || undefined,
  };
}
