import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { OperatorInspectionError, normalizeInspectionError } from "@aao/operator-inspection";
import { StudioOverviewSchema, StudioProjectSchema, StudioSessionSchema } from "./contracts.js";
import { parseCookie, type StudioSessionStore } from "./session.js";
import type { StudioHostContext } from "./project-source.js";

const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function hostnameOf(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  return trimmed.split(":")[0] ?? "";
}

export function isLoopbackRequest(request: FastifyRequest): boolean {
  const host = request.headers.host;
  if (typeof host !== "string" || !LOOPBACK_NAMES.has(hostnameOf(host))) return false;
  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = request.headers.origin;
  if (origin !== undefined) {
    try {
      const url = new URL(origin);
      if (!LOOPBACK_NAMES.has(url.hostname.toLowerCase())) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  const normalized = normalizeInspectionError(err);
  return reply.code(normalized.httpStatus()).send(normalized.toResponse());
}

function queryString(request: FastifyRequest, key: string): string | undefined {
  const value = (request.query as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function registerStudioRoutes(
  app: FastifyInstance,
  host: StudioHostContext,
  sessions: StudioSessionStore,
): void {
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    const studio = path.startsWith("/api/v1/studio") || path === "/studio" || path.startsWith("/studio/");
    if (!studio) return;
    if (!isLoopbackRequest(request)) {
      return reply.code(403).send({ error: { code: "INSPECTION_INVALID_REQUEST", message: "Studio accepts loopback requests only." } });
    }
  });

  const requireSession = async (request: FastifyRequest, reply: FastifyReply) => {
    const sid = parseCookie(request.headers.cookie, sessions.cookieName());
    const session = sid ? sessions.get(sid) : undefined;
    if (!session) {
      return reply.code(401).send({ error: { code: "STUDIO_UNAUTHENTICATED", message: "Studio requires an operator session issued by this process." } });
    }
    return session;
  };

  app.post("/api/v1/studio/session", async (request, reply) => {
    if (request.headers["sec-fetch-site"] === "cross-site") {
      return reply.code(403).send({ error: { code: "INSPECTION_INVALID_REQUEST", message: "Cross-origin session requests are refused." } });
    }
    const body = request.body;
    const token = body && typeof body === "object" && "token" in body && typeof (body as { token: unknown }).token === "string"
      ? (body as { token: string }).token
      : "";
    const issued = sessions.issue(token);
    if (!issued) {
      return reply.code(401).send({ error: { code: "STUDIO_UNAUTHENTICATED", message: "Operator token is invalid." } });
    }
    const payload = StudioSessionSchema.parse({
      authenticated: true,
      operator: { id: "local.studio.operator", type: "user" },
      boundHost: "loopback",
      expiresAt: new Date(issued.expiresAt).toISOString(),
      dataClass: host.dataClass,
    });
    return reply
      .header("set-cookie", sessions.cookieHeader(issued.id))
      .header("cache-control", "no-store")
      .send(payload);
  });

  app.get("/api/v1/studio/session", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    return reply.header("cache-control", "no-store").send(StudioSessionSchema.parse({
      authenticated: true,
      operator: { id: "local.studio.operator", type: "user" },
      boundHost: "loopback",
      expiresAt: new Date(session.expiresAt).toISOString(),
      dataClass: host.dataClass,
    }));
  });

  app.post("/api/v1/studio/session/revoke", async (request, reply) => {
    const sid = parseCookie(request.headers.cookie, sessions.cookieName());
    if (sid) sessions.revoke(sid);
    return reply.header("set-cookie", sessions.cookieHeader("", true)).code(204).send();
  });

  const read = <T>(handler: (request: FastifyRequest) => Promise<T>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await requireSession(request, reply);
      if (!session) return;
      if (request.method !== "GET" && request.method !== "HEAD") {
        return reply.code(405).header("allow", "GET, HEAD").send({ error: { code: "INSPECTION_INVALID_REQUEST", message: "Studio inspection is read-only." } });
      }
      try {
        return await handler(request);
      } catch (err) {
        if (err instanceof OperatorInspectionError) return sendError(reply, err);
        return sendError(reply, err);
      }
    };

  app.get("/api/v1/studio/project", read(async () => StudioProjectSchema.parse(await host.studio.project())));
  app.get("/api/v1/studio/overview", read(async () => StudioOverviewSchema.parse(await host.studio.overview())));
  app.get("/api/v1/studio/workflows", read(async () => ({ workflows: await host.studio.workflows() })));
  app.get("/api/v1/studio/workflows/:id", read(async (request) => {
    const id = (request.params as { id: string }).id;
    const workflow = await host.studio.workflow(id);
    if (!workflow) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", `Unknown workflow '${id}'.`);
    return { workflow };
  }));
  app.get("/api/v1/studio/runs", read(async (request) => ({
    runs: await host.studio.runs({
      search: queryString(request, "search"),
      status: queryString(request, "status"),
      workflowId: queryString(request, "workflowId"),
      sort: queryString(request, "sort") === "createdAt" ? "createdAt" : "updatedAt",
    }),
  })));
  app.get("/api/v1/studio/runs/:id", read(async (request) => {
    const id = (request.params as { id: string }).id;
    const detail = await host.studio.run(id);
    if (!detail) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", `Unknown run '${id}'.`);
    return {
      evidenceKind: detail.evidenceKind,
      summary: detail.summary,
      durable: detail.durable ?? null,
      inspection: detail.inspection ?? null,
    };
  }));
  app.get("/api/v1/studio/approvals", read(async () => ({ approvals: await host.studio.approvals() })));
  app.get("/api/v1/studio/integrations", read(async () => ({
    liveProviderVerification: "NOT_VERIFIED",
    integrations: await host.studio.integrations(),
  })));
}
