import { createHash } from "node:crypto";
import type { HostedConfig, HostedTenant } from "@aao/config";
import { MEMBER_ROLES, type MemberRole } from "@aao/durability";
import type { StudioAuthority } from "../studio/session.js";
import { AuthError } from "./errors.js";

/**
 * What each role may do in the control plane (ADR-052). Everyone may read.
 * `admin` manages members and keys, and nothing else: it neither starts nor
 * approves. Governance still checks every single decision after this.
 */
const AUTHORITIES: Readonly<Record<MemberRole, readonly StudioAuthority[]>> = {
  viewer: ["inspect"],
  requester: ["inspect", "execute"],
  reviewer: ["inspect", "review"],
  admin: ["inspect"],
};
export const authoritiesOf = (roles: readonly MemberRole[]): readonly StudioAuthority[] =>
  (["review", "execute", "inspect"] as const).filter((authority) => roles.some((role) => AUTHORITIES[role].includes(authority)));

export interface VerifiedMembership {
  readonly tenant: HostedTenant;
  readonly actorId: string;
  readonly roles: readonly MemberRole[];
  readonly displayName?: string;
  readonly email?: string;
}

/** Reads a claim by its exact name, or by a dotted path such as `realm_access.roles`. */
function claimValues(claims: Readonly<Record<string, unknown>>, name: string): readonly string[] {
  const own = (value: unknown, key: string) => (value !== null && typeof value === "object" && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined);
  const value = Object.hasOwn(claims, name) ? claims[name] : name.split(".").reduce<unknown>(own, claims);
  return typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const shortText = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = [...value].filter((letter) => letter >= " " && letter !== "\u007f").join("").trim().slice(0, 200);
  return text || undefined;
};

/** The same person always gets the same ID. An email address can change hands, so it is never the identity. */
export const actorIdOf = (issuer: string, subject: string): string => `user.${createHash("sha256").update(JSON.stringify([issuer, subject])).digest("hex").slice(0, 32)}`;

/**
 * Turns verified claims into a tenant and roles, or refuses. There is no
 * default for either. `requested` only chooses between tenants that the
 * claims already prove.
 */
export function membershipOf(config: HostedConfig, claims: Readonly<Record<string, unknown>> & { sub: string }, requested?: string): VerifiedMembership {
  const proven = claimValues(claims, config.oidc.tenantClaim);
  const tenants = config.tenants.filter((item) => proven.includes(item.claim) && (requested === undefined || item.id === requested));
  if (tenants.length === 0) throw new AuthError("AUTH_NO_TENANT", 403, "Your account does not belong to a tenant of this installation.");
  if (tenants.length > 1) throw new AuthError("AUTH_CHOOSE_TENANT", 403, "Your account belongs to several tenants. Open the sign-in link of the one you need.");
  const tenant = tenants[0]!;
  const groups = claimValues(claims, config.oidc.rolesClaim);
  const roles = MEMBER_ROLES.filter((role) => tenant.roles[role].some((value) => groups.includes(value)));
  if (roles.length === 0) throw new AuthError("AUTH_NO_ROLE", 403, "Your account has no AAO role in this tenant.");
  const displayName = shortText(claims.name) ?? shortText(claims.preferred_username);
  const email = shortText(claims.email);
  return { tenant, actorId: actorIdOf(config.oidc.issuer, claims.sub), roles, ...(displayName ? { displayName } : {}), ...(email ? { email } : {}) };
}
