import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Principal } from "@aao/contracts";
import type { MemberRole } from "@aao/durability";

const COOKIE = "aao_studio_sid";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export type StudioAuthority = "inspect" | "execute" | "review";

export interface StudioBoundIdentity {
  readonly principal: Principal;
  readonly authority: StudioAuthority;
  readonly hostEntry?: string;
}

export interface StudioSessionRecord {
  readonly id: string;
  readonly expiresAt: number;
  readonly csrfToken: string;
  readonly identity: StudioBoundIdentity;
  /** Hosted sessions only (ADR-052). One person can hold several authorities there, and `identity` shows the highest. */
  readonly member?: {
    readonly tenant: { readonly id: string; readonly name: string };
    readonly roles: readonly MemberRole[];
    readonly displayName?: string;
    readonly authorities: readonly StudioAuthority[];
  };
}

/** The identity this session uses for one kind of work, or nothing if it may not do it. */
export function identityAs(session: StudioSessionRecord, authority: StudioAuthority): StudioBoundIdentity | undefined {
  if (session.member) return session.member.authorities.includes(authority) ? { principal: session.identity.principal, authority } : undefined;
  return session.identity.authority === authority ? session.identity : undefined;
}

export interface StudioLoginCredential {
  readonly token: string;
  readonly identity: StudioBoundIdentity;
  /** Viewer bootstrap is one-time. Host-attested identity tokens are process-scoped and revocable. */
  readonly oneTime: boolean;
}

export interface StudioSessionStore {
  readonly bootstrapToken: string;
  addCredential(credential: StudioLoginCredential): void;
  revokeCredential(token: string): void;
  issue(token: string): StudioSessionRecord | undefined;
  get(sessionId: string): StudioSessionRecord | undefined;
  revoke(sessionId: string): void;
  cookieName(): string;
  cookieHeader(sessionId: string, expired?: boolean): string;
}

function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function equal(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === name) return rest.join("=");
  }
  return undefined;
}

export function createStudioSessionStore(now: () => number = Date.now): StudioSessionStore {
  const bootstrapToken = randomBytes(32).toString("hex");
  const credentials: { hash: Buffer; identity: StudioBoundIdentity; oneTime: boolean; consumed: boolean }[] = [
    {
      hash: hashToken(bootstrapToken),
      identity: { principal: { id: "local.studio.viewer", type: "user" }, authority: "inspect" },
      oneTime: true,
      consumed: false,
    },
  ];
  const sessions = new Map<string, StudioSessionRecord>();

  return {
    bootstrapToken,
    addCredential(credential) {
      credentials.push({
        hash: hashToken(credential.token),
        identity: credential.identity,
        oneTime: credential.oneTime,
        consumed: false,
      });
    },
    revokeCredential(token) {
      const hashed = hashToken(token);
      for (const item of credentials) {
        if (equal(item.hash, hashed)) item.consumed = true;
      }
    },
    cookieName: () => COOKIE,
    cookieHeader(sessionId, expired = false) {
      const maxAge = expired ? 0 : Math.floor(SESSION_TTL_MS / 1000);
      return `${COOKIE}=${expired ? "" : sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
    },
    issue(token) {
      const hashed = hashToken(token);
      const match = credentials.find((item) => !item.consumed && equal(item.hash, hashed));
      if (!match) return undefined;
      if (match.oneTime) match.consumed = true;
      const id = randomBytes(24).toString("hex");
      const record: StudioSessionRecord = {
        id,
        expiresAt: now() + SESSION_TTL_MS,
        csrfToken: randomBytes(24).toString("hex"),
        identity: match.identity,
      };
      sessions.set(id, record);
      return record;
    },
    get(sessionId) {
      const record = sessions.get(sessionId);
      if (!record) return undefined;
      if (record.expiresAt <= now()) {
        sessions.delete(sessionId);
        return undefined;
      }
      return record;
    },
    revoke(sessionId) {
      sessions.delete(sessionId);
    },
  };
}
