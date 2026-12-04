import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const COOKIE = "aao_studio_sid";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export interface StudioSessionRecord {
  readonly id: string;
  readonly expiresAt: number;
}

export interface StudioSessionStore {
  readonly bootstrapToken: string;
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
  const bootstrapHash = hashToken(bootstrapToken);
  const sessions = new Map<string, StudioSessionRecord>();

  return {
    bootstrapToken,
    cookieName: () => COOKIE,
    cookieHeader(sessionId, expired = false) {
      const maxAge = expired ? 0 : Math.floor(SESSION_TTL_MS / 1000);
      return `${COOKIE}=${expired ? "" : sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
    },
    issue(token) {
      if (!equal(hashToken(token), bootstrapHash)) return undefined;
      const id = randomBytes(24).toString("hex");
      const record = { id, expiresAt: now() + SESSION_TTL_MS };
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
