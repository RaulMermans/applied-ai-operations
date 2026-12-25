import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { HostedConfig } from "@aao/config";
import type { TenantDirectory } from "@aao/durability";
import { requireCsrf, requireJson, studioError } from "../studio/routes.js";
import { issueApiKey, keyPrefix } from "./api-keys.js";
import { AuthError } from "./errors.js";
import type { HostedEntry, HostedGate } from "./gate.js";
import type { OidcFlow } from "./oidc.js";
import { membershipOf } from "./rbac.js";
import type { SessionManager } from "./sessions.js";

const PAGE_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const page = (reply: FastifyReply, error: AuthError) => reply.code(error.status).headers({ "content-security-policy": PAGE_CSP, "cache-control": "no-store" }).type("text/html; charset=utf-8")
  .send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>AAO sign-in</title><h1>You are not signed in</h1><p>${error.message}</p><p><a href="/studio">Open Studio</a></p></html>`);

/** Where a sign-in may return to. Anything else goes to Studio, so a link cannot send a person to another site. */
export const safeReturn = (value: unknown): string => (typeof value === "string" && /^(?:\/approve|\/studio(?:#\/[\w./:%-]{0,300})?)$/.test(value) ? value : "/studio");

const text = (query: unknown, name: string) => { const value = (query as Record<string, unknown> | undefined)?.[name]; return typeof value === "string" && value ? value : undefined; };

export function registerAuthRoutes(app: FastifyInstance, { config, flow, sessions, gate, directoryOf }: {
  config: HostedConfig; flow: OidcFlow; sessions: SessionManager; gate: HostedGate; directoryOf: (tenantId: string) => TenantDirectory | undefined;
}): void {
  const answer = (reply: FastifyReply, error: unknown) => page(reply, error instanceof AuthError ? error : new AuthError("AUTH_UNAVAILABLE", 503, "Sign-in is not available. Try again later."));

  app.get("/auth/login", async (request, reply) => {
    try {
      const tenant = text(request.query, "tenant");
      const { url, attemptId } = await flow.begin({ returnTo: safeReturn(text(request.query, "returnTo")), ...(tenant && config.tenants.some((item) => item.id === tenant) ? { tenant } : {}) });
      return await reply.header("set-cookie", sessions.loginCookie(attemptId)).header("cache-control", "no-store").redirect(url, 302);
    } catch (error) { return answer(reply, error); }
  });

  app.get("/auth/callback", async (request, reply) => {
    void reply.header("set-cookie", sessions.loginCleared);
    try {
      const { claims, returnTo, tenant } = await flow.complete(sessions.loginAttempt(request.headers.cookie), request.url.split("?")[1] ?? "");
      const membership = membershipOf(config, claims, tenant);
      const cookie = await sessions.open(directoryOf(membership.tenant.id)!, membership);
      if (!cookie) throw new AuthError("AUTH_MEMBER_DISABLED", 403, "An admin disabled your account in this tenant.");
      // A sign-in replaces the session this browser had, also when it was someone else's.
      await sessions.close(request.headers.cookie, directoryOf);
      return await reply.header("set-cookie", cookie).header("cache-control", "no-store").redirect(returnTo, 302);
    } catch (error) { return answer(reply, error); }
  });

  // Ends the AAO session. The session at the identity provider is that provider's own.
  app.post("/auth/logout", async (request, reply) => {
    const entry = await gate.enter(request, reply);
    if (!entry || !requireJson(request, reply) || !requireCsrf(request, reply, gate.sessionOf(entry))) return reply;
    await sessions.close(request.headers.cookie, directoryOf);
    return reply.header("set-cookie", sessions.cleared).header("cache-control", "no-store").code(204).send();
  });
}

const KeyRequest = z.object({ name: z.string().trim().min(1).max(100), expiresInDays: z.number().int().min(1).max(365).optional() }).strict();
const StatusRequest = z.object({ status: z.enum(["active", "disabled"]) }).strict();

/** Members and API keys of the admin's own tenant. Roles are not here: the identity provider gives them. */
export function registerAdminRoutes(app: FastifyInstance, gate: HostedGate, now: () => number = Date.now): void {
  const admin = (method: "GET" | "POST", url: string, handle: (entry: HostedEntry, params: Record<string, string>, body: unknown, reply: FastifyReply) => Promise<unknown>) =>
    app.route({ method, url: `/api/v1/studio/admin${url}`, handler: async (request, reply) => {
      const entry = await gate.enter(request, reply);
      if (!entry) return reply;
      if (method === "POST" && (!requireJson(request, reply) || !requireCsrf(request, reply, gate.sessionOf(entry)))) return reply;
      if (!entry.hosted.member.roles.includes("admin")) return studioError(reply, 403, "STUDIO_FORBIDDEN", "Only an admin of this tenant can do that.");
      void reply.header("cache-control", "no-store");
      try { return await handle(entry, request.params as Record<string, string>, request.body, reply); } catch { return studioError(reply, 503, "AUTH_UNAVAILABLE", "The change could not be stored. Nothing was changed."); }
    } });
  const invalid = (reply: FastifyReply) => studioError(reply, 400, "STUDIO_INVALID_REQUEST", "The request is not valid.");
  const missing = (reply: FastifyReply) => studioError(reply, 404, "STUDIO_NOT_FOUND", "There is no such entry in this tenant.");

  admin("GET", "/members", async ({ tenant }) => ({ members: await tenant.scope.directory.members() }));
  admin("POST", "/members/:id/status", async ({ tenant, hosted }, { id }, body, reply) => {
    const parsed = StatusRequest.safeParse(body);
    if (!parsed.success) return invalid(reply);
    if (id === hosted.member.actorId) return studioError(reply, 409, "STUDIO_INVALID_REQUEST", "Another admin must change your own access.");
    return (await tenant.scope.directory.setMemberStatus(id!, parsed.data.status, hosted.member.actorId)) ? { actorId: id, ...parsed.data } : missing(reply);
  });
  admin("GET", "/api-keys", async ({ tenant }) => ({ apiKeys: (await tenant.scope.directory.apiKeys()).map((item) => ({ ...item, prefix: keyPrefix(tenant.config.id, item.keyId) })) }));
  admin("POST", "/api-keys", async ({ tenant, hosted }, _params, body, reply) => {
    const parsed = KeyRequest.safeParse(body);
    if (!parsed.success) return invalid(reply);
    const { name, expiresInDays } = parsed.data;
    const { key, record } = await issueApiKey(tenant.config.id, tenant.scope.directory, { name, createdBy: hosted.member.actorId, ...(expiresInDays ? { expiresAt: now() + expiresInDays * 86_400_000 } : {}) });
    return reply.code(201).send({ key, apiKey: { ...record, prefix: keyPrefix(tenant.config.id, record.keyId) } });
  });
  admin("POST", "/api-keys/:id/revoke", async ({ tenant, hosted }, { id }, _body, reply) =>
    ((await tenant.scope.directory.revokeApiKey(id!, hosted.member.actorId)) ? { keyId: id, revoked: true } : missing(reply)));
}
