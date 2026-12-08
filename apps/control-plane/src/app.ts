import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  OperatorInspectionError,
  createOperatorInspectionService,
  normalizeInspectionError,
  type AdvancedRunInspection,
  type OperatorInspectionService,
  type OperatorInspectionSource,
} from "@aao/operator-inspection";
import { registerStudioRoutes } from "./studio/routes.js";
import { registerStudioStatic } from "./studio/static.js";
import { createStudioSessionStore, parseCookie, type StudioSessionStore } from "./studio/session.js";
import type { StudioHostContext } from "./studio/project-source.js";
import { isExactStudioOrigin } from "./studio/origin.js";
import {
  renderControlCenterHtml,
  renderIntegrationDiagnosticsHtml,
  renderNotFoundHtml,
  renderRunDetailHtml,
} from "./ui.js";

/** A small, deterministic health payload. No decorative timestamps. */
function healthPayload(): { service: string; status: "ok" } {
  return { service: "aao-control-plane", status: "ok" };
}

export interface BuildAppOptions {
  /**
   * Trusted-host-supplied read-only inspection source. When omitted, no
   * inspection routes are registered. Requests can never supply sources or paths.
   */
  readonly inspectionSource?: OperatorInspectionSource;
  /** Trusted Studio host selected at process startup. Browser requests cannot supply a project root. */
  readonly studio?: StudioHostContext;
  readonly studioSessions?: StudioSessionStore;
  readonly studioDistRoot?: string;
}

const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
// No scripts, no external loads, and never framed by another page (clickjacking).
const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function hostnameOf(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  return trimmed.split(":")[0] ?? "";
}

function isLoopbackRequest(request: FastifyRequest): boolean {
  const host = request.headers.host;
  if (typeof host !== "string" || !LOOPBACK_NAMES.has(hostnameOf(host))) return false;
  // A browser marks requests initiated by another site; they never reach inspection, even as GET.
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

/** Builds the Fastify application without binding a port. Kept separate from
 * process startup (see server.ts) so it can be tested with `inject()`. */
export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });

  // Is the process alive? No dependency checks.
  app.get("/health/live", async () => healthPayload());

  // Have the dependencies that currently exist initialized successfully?
  app.get("/health/ready", async () => healthPayload());

  const studioSessions = options.studioSessions ?? (options.studio ? createStudioSessionStore() : undefined);
  if (options.studio && studioSessions) {
    registerStudioRoutes(app, options.studio, studioSessions);
    registerStudioStatic(app, options.studioDistRoot);
  }

  if (options.inspectionSource === undefined) return app;

  const service: OperatorInspectionService = createOperatorInspectionService(options.inspectionSource);

  // Read-only guard: loopback Host/Origin only, GET only, no CORS headers ever emitted.
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    const inspected =
      path.startsWith("/api/v1/inspection") ||
      path === "/" ||
      path.startsWith("/control-center");
    if (!inspected) return;
    if (options.studio && options.studio.protectInspection) {
      if (!isExactStudioOrigin(request, options.studio.allowedOrigin)) {
        return reply.code(403).send({ error: { code: "INSPECTION_INVALID_REQUEST", message: "Project inspection requires the exact Studio origin." } });
      }
    } else if (!isLoopbackRequest(request)) {
      return reply.code(403).send({ error: { code: "INSPECTION_INVALID_REQUEST", message: "Control Center accepts loopback requests only." } });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return reply.code(405).header("allow", "GET, HEAD").send({ error: { code: "INSPECTION_INVALID_REQUEST", message: "Inspection surface is read-only." } });
    }
    if (options.studio?.protectInspection && studioSessions) {
      const sid = parseCookie(request.headers.cookie, studioSessions.cookieName());
      const session = sid ? studioSessions.get(sid) : undefined;
      if (!session) {
        return reply.code(401).header("cache-control", "no-store").send({ error: { code: "STUDIO_UNAUTHENTICATED", message: "Protected project inspection requires a Studio session." } });
      }
    }
  });

  const guarded = <T>(handler: (request: FastifyRequest) => Promise<T>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return await handler(request);
      } catch (err) {
        return sendError(reply, err);
      }
    };

  const base = "/api/v1/inspection";
  app.get(`${base}/overview`, guarded(() => service.getOverview()));
  app.get(`${base}/companies`, guarded(async () => ({ companies: await service.listCompanies() })));
  app.get(`${base}/packs`, guarded((r) => service.listCapabilityPacks(r.query)));
  app.get(`${base}/workflows`, guarded(async () => ({ workflows: await service.listWorkflows() })));
  app.get(`${base}/runs`, guarded(async (r) => ({ runs: await service.listKnownRuns(r.query) })));
  app.get(`${base}/runs/:runId`, guarded((r) => service.getRunInspection((r.params as { runId: string }).runId)));
  app.get(`${base}/runs/:runId/trace`, guarded((r) => service.getRunTraceInspection((r.params as { runId: string }).runId, r.query)));
  app.get(`${base}/runs/:runId/analysis`, guarded((r) => service.getAdvancedRunInspection((r.params as { runId: string }).runId)));
  app.get(
    `${base}/companies/:companyId/packs/:packRef/diagnostics`,
    guarded((r) => {
      const { companyId, packRef } = r.params as { companyId: string; packRef: string };
      return service.getIntegrationDiagnostics(companyId, packRef);
    })
  );
  app.get(`${base}/approvals`, guarded(async () => ({ approvals: await service.listKnownApprovals() })));
  app.get(`${base}/approvals/:approvalId`, guarded(async (r) => ({ approval: await service.getApprovalSummary((r.params as { approvalId: string }).approvalId) })));
  app.get(`${base}/evaluations`, guarded(async (r) => ({ evaluations: await service.listKnownEvaluationResults(r.query) })));

  const page = async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const overview = await service.getOverview();
      return reply
        .header("content-type", "text/html; charset=utf-8")
        .header("content-security-policy", HTML_CSP)
        .header("x-content-type-options", "nosniff")
        .send(renderControlCenterHtml(overview));
    } catch (err) {
      if (err instanceof OperatorInspectionError) return sendError(reply, err);
      return sendError(reply, err);
    }
  };
  app.get("/", page);
  app.get("/control-center", page);

  app.get(
    "/control-center/companies/:companyId/packs/:packRef",
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { companyId, packRef } = request.params as { companyId: string; packRef: string };
      try {
        const report = await service.getIntegrationDiagnostics(companyId, packRef);
        const provenance = await service.getProvenance();
        return reply
          .header("content-type", "text/html; charset=utf-8")
          .header("content-security-policy", HTML_CSP)
          .header("x-content-type-options", "nosniff")
          .send(renderIntegrationDiagnosticsHtml(report, provenance));
      } catch (err) {
        const normalized = normalizeInspectionError(err);
        if (normalized.code === "INSPECTION_NOT_FOUND" || normalized.code === "INSPECTION_INVALID_REQUEST") {
          const provenance = await service.getProvenance();
          return reply
            .code(normalized.code === "INSPECTION_NOT_FOUND" ? 404 : 400)
            .header("content-type", "text/html; charset=utf-8")
            .header("content-security-policy", HTML_CSP)
            .header("x-content-type-options", "nosniff")
            .send(
              renderNotFoundHtml(
                `INSPECTION_NOT_FOUND: Company '${companyId}' or Pack '${packRef}' was not found in known inspection sources.`,
                provenance
              )
            );
        }
        return sendError(reply, err);
      }
    }
  );

  app.get("/control-center/runs/:runId", async (request: FastifyRequest, reply: FastifyReply) => {
    const { runId } = request.params as { runId: string };
    const { nodeId } = (request.query as { nodeId?: string }) ?? {};
    try {
      const runInspection = await service.getRunInspection(runId);
      let advanced: AdvancedRunInspection | undefined;
      let advancedUnavailable: string | undefined;
      try {
        advanced = await service.getAdvancedRunInspection(runId);
      } catch (err) {
        // Basic summary inspection still renders; the missing analysis is stated, never faked.
        advancedUnavailable = normalizeInspectionError(err).code;
      }
      const provenance = await service.getProvenance();
      return reply
        .header("content-type", "text/html; charset=utf-8")
        .header("content-security-policy", HTML_CSP)
        .header("x-content-type-options", "nosniff")
        .send(renderRunDetailHtml(runInspection, provenance, advanced, nodeId, advancedUnavailable));
    } catch (err) {
      const normalized = normalizeInspectionError(err);
      if (normalized.code === "INSPECTION_NOT_FOUND" || normalized.code === "INSPECTION_INVALID_REQUEST") {
        const provenance = await service.getProvenance();
        return reply
          .code(normalized.code === "INSPECTION_NOT_FOUND" ? 404 : 400)
          .header("content-type", "text/html; charset=utf-8")
          .header("content-security-policy", HTML_CSP)
          .header("x-content-type-options", "nosniff")
          .send(
            renderNotFoundHtml(
              `INSPECTION_RUN_NOT_FOUND: Run '${runId}' was not found in known inspection sources.`,
              provenance
            )
          );
      }
      return sendError(reply, err);
    }
  });

  // Any other non-GET method on the inspection prefix is refused by the guard; unknown GETs are 404.
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: { code: "INSPECTION_NOT_FOUND", message: `Unknown route ${request.method} ${request.url.split("?")[0]}` } });
  });

  return app;
}
