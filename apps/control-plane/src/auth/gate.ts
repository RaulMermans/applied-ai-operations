import type { FastifyReply, FastifyRequest } from "fastify";
import type { TenantDirectory } from "@aao/durability";
import { hostHeaderForOrigin } from "../studio/origin.js";
import { studioError, type StudioGate } from "../studio/routes.js";
import type { StudioSessionRecord } from "../studio/session.js";
import { authoritiesOf } from "./rbac.js";
import type { HostedSession, SessionManager } from "./sessions.js";
import type { TenantRuntime } from "./tenants.js";

/** Pages that a link on another site may open. They hold no data. Every API call comes from our own page. */
const isPage = (path: string) => path === "/" || path === "/approve" || path === "/studio" || path.startsWith("/studio/") || path === "/auth/login" || path === "/auth/callback";

/**
 * Whether a request reached the configured address from our own page. The
 * address comes from the configuration. Headers such as `X-Forwarded-Host`,
 * `X-Tenant-Id`, or `X-Actor-Id` are never read anywhere.
 */
export function isAdmitted(request: FastifyRequest, publicOrigin: string): boolean {
  const { host, origin } = request.headers;
  if (host?.toLowerCase() !== hostHeaderForOrigin(publicOrigin).toLowerCase()) return false;
  const read = request.method === "GET" || request.method === "HEAD";
  if (read && isPage(request.url.split("?")[0] ?? "")) return true;
  if (origin !== undefined && origin !== publicOrigin) return false;
  const site = request.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin" || site === "none";
}

export interface HostedEntry { readonly tenant: TenantRuntime; readonly hosted: HostedSession }
export interface HostedGate extends StudioGate {
  /** The signed-in person, or nothing after it answered with 401. */
  enter(request: FastifyRequest, reply: FastifyReply): Promise<HostedEntry | undefined>;
  sessionOf(entry: HostedEntry): StudioSessionRecord;
}

export function createHostedGate({ sessions, tenants, directoryOf }: { sessions: SessionManager; tenants: ReadonlyMap<string, TenantRuntime>; directoryOf: (tenantId: string) => TenantDirectory | undefined }): HostedGate {
  const enter: HostedGate["enter"] = async (request, reply) => {
    const hosted = await sessions.read(request.headers.cookie, directoryOf);
    const tenant = hosted && tenants.get(hosted.tenantId);
    if (hosted && tenant) return { hosted, tenant };
    studioError(reply, 401, "AUTH_REQUIRED", "Sign in to continue.");
    return undefined;
  };
  const sessionOf = ({ hosted, tenant }: HostedEntry): StudioSessionRecord => {
    const authorities = authoritiesOf(hosted.member.roles);
    return {
      id: hosted.id, expiresAt: hosted.expiresAt, csrfToken: hosted.csrfToken,
      identity: { principal: { id: hosted.member.actorId, type: "user" }, authority: authorities[0] ?? "inspect" },
      member: { tenant: { id: tenant.config.id, name: tenant.config.name }, roles: hosted.member.roles, authorities, ...(hosted.member.displayName ? { displayName: hosted.member.displayName } : {}) },
    };
  };
  return {
    boundHost: "hosted-oidc", enter, sessionOf,
    async authenticate(request, reply) {
      const entry = await enter(request, reply);
      return entry && { host: entry.tenant.host, session: sessionOf(entry) };
    },
  };
}
