import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Everything a link is bound to. Changing any of it breaks the signature. */
const ClaimsSchema = z.object({
  v: z.literal(1),
  id: z.string().regex(/^[a-f0-9]{32}$/),
  /** Set in hosted mode only, and required there (ADR-052). */
  tenantId: z.string().min(1).max(63).optional(),
  runId: z.string().min(1).max(256),
  approvalId: z.string().min(1).max(256),
  reviewerId: z.string().min(1).max(256),
  /** The Approval fingerprint: it covers the Run, Node, state revision, and exact payload. */
  payloadDigest: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(["approve", "reject"]),
  channel: z.enum(["remote-link", "remote-webhook"]),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
}).strict();
export type RemoteApprovalClaims = z.infer<typeof ClaimsSchema>;

const PREFIX = "aao1";
const MAX_TOKEN_LENGTH = 2_048;

const mac = (secret: string, body: string) => createHmac("sha256", secret).update(`aao.remote-approval.token.v1\n${body}`).digest();

export function signRemoteToken(secret: string, claims: Omit<RemoteApprovalClaims, "v" | "id">): { token: string; claims: RemoteApprovalClaims } {
  const full = ClaimsSchema.parse({ v: 1, id: randomBytes(16).toString("hex"), ...claims });
  const body = `${PREFIX}.${Buffer.from(JSON.stringify(full)).toString("base64url")}`;
  return { token: `${body}.${mac(secret, body).toString("base64url")}`, claims: full };
}

/** Checks the signature in constant time before it reads anything from the token. */
export function verifyRemoteToken(secret: string, token: unknown, now: number): { ok: true; claims: RemoteApprovalClaims } | { ok: false; reason: "invalid" | "expired" } {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return invalid;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return invalid;
  const expected = mac(secret, `${parts[0]}.${parts[1]}`);
  const given = Buffer.from(parts[2]!, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return invalid;
  let raw: unknown;
  try { raw = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")); } catch { return invalid; }
  const claims = ClaimsSchema.safeParse(raw);
  if (!claims.success) return invalid;
  return claims.data.exp <= now ? { ok: false, reason: "expired" } : { ok: true, claims: claims.data };
}
