import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { hostHeaderForOrigin } from "../studio/origin.js";
import { REMOTE_CSP, REMOTE_CSS, REMOTE_HTML, REMOTE_JS } from "./page.js";
import type { RemoteApprovals } from "./service.js";
import { closeConnectionsOnStop } from "../graceful-close.js";

const STATUS: Readonly<Record<string, number>> = {
  REMOTE_APPROVAL_INVALID: 401,
  REMOTE_APPROVAL_EXPIRED: 410,
  REMOTE_APPROVAL_FORBIDDEN: 403,
  REMOTE_APPROVAL_USED: 409,
  REMOTE_APPROVAL_STALE: 409,
  REMOTE_APPROVAL_REASON: 422,
  STUDIO_FORBIDDEN: 403,
  STUDIO_NOT_FOUND: 409,
  STUDIO_STALE_PROPOSAL: 409,
  STUDIO_SUBJECT_UNAVAILABLE: 409,
  APPROVAL_ALREADY_RESOLVED: 409,
};

/** Only errors written for this surface keep their text. Anything else is reduced to a fixed sentence. */
function sendRefusal(reply: FastifyReply, error: unknown): FastifyReply {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  const status = STATUS[code] ?? (code.startsWith("APPROVAL_") ? 403 : 500);
  const message = code.startsWith("REMOTE_APPROVAL_") && status !== 500
    ? (error as Error).message
    : status === 409 ? "This request was already decided or has changed. Nothing was done."
      : status === 403 ? "This decision is not allowed for the reviewer named in the link."
        : "The decision could not be processed. Open Studio to check its state.";
  return reply.code(status).send({ error: { code: status === 500 ? "REMOTE_APPROVAL_FAILED" : code, message } });
}

const PAGE_HEADERS = { "content-security-policy": REMOTE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" };

/**
 * The only surface that may be reachable from outside (ADR-050). It is a
 * separate server with four fixed resources. It has no session, no cookie,
 * and no inspection route, and it does not know Studio's routes.
 */
export function buildRemoteApprovalApp(remote: RemoteApprovals): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 });
  closeConnectionsOnStop(app);
  const expectedHost = hostHeaderForOrigin(remote.publicOrigin).toLowerCase();

  app.addHook("onRequest", async (request, reply) => {
    reply.headers(PAGE_HEADERS);
    const { host, origin } = request.headers;
    const read = request.method === "GET" || request.method === "HEAD";
    if (host?.toLowerCase() !== expectedHost || (origin !== undefined && origin !== remote.publicOrigin) || (!read && request.headers["sec-fetch-site"] === "cross-site")) {
      return reply.code(403).send({ error: { code: "REMOTE_APPROVAL_ORIGIN", message: "This address is not served here." } });
    }
  });
  app.setErrorHandler((error: { statusCode?: number }, _request, reply) => {
    const status = error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    void reply.code(status).send({ error: { code: "REMOTE_APPROVAL_REQUEST", message: "The request could not be read." } });
  });
  app.setNotFoundHandler((_request, reply) => { void reply.code(404).send({ error: { code: "REMOTE_APPROVAL_NOT_FOUND", message: "Not found." } }); });

  registerRemoteApprovalRoutes(app, async () => ({ remote }));
  return app;
}

/**
 * The page and its two actions. `entry` finds the service for a request. In
 * hosted mode it answers with 401 itself if nobody is signed in.
 */
export function registerRemoteApprovalRoutes(app: FastifyInstance, entry: (request: FastifyRequest, reply: FastifyReply) => Promise<{ remote: RemoteApprovals | undefined; actorId?: string } | undefined>): void {
  const asset = (path: string, type: string, body: string) => app.get(path, async (_request, reply) => reply.headers(PAGE_HEADERS).type(type).send(body));
  asset("/approve", "text/html; charset=utf-8", REMOTE_HTML);
  asset("/approve.css", "text/css; charset=utf-8", REMOTE_CSS);
  asset("/approve.js", "text/javascript; charset=utf-8", REMOTE_JS);

  const action = (path: string, handle: (remote: RemoteApprovals, body: { token?: unknown; reason?: unknown }, actorId?: string) => Promise<unknown>) => app.post(path, async (request, reply) => {
    if (!(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return reply.code(415).send({ error: { code: "REMOTE_APPROVAL_REQUEST", message: "Send application/json." } });
    const body = request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {};
    const found = await entry(request, reply);
    if (!found) return reply;
    try {
      if (!found.remote) throw Object.assign(new Error("Remote approvals are not set up for this tenant."), { code: "REMOTE_APPROVAL_FORBIDDEN" });
      return await handle(found.remote, body, found.actorId);
    } catch (error) {
      return sendRefusal(reply, error);
    }
  });
  action("/api/v1/remote/preview", (remote, body, actorId) => remote.preview(body.token, actorId));
  action("/api/v1/remote/decision", (remote, body, actorId) => remote.decide(body.token, body.reason, actorId));
}
