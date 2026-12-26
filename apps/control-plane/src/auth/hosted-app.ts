import Fastify, { type FastifyInstance } from "fastify";
import { loadHostedInstallation, requiredVariable, type EnvRecord } from "@aao/config";
import { createPostgresTenancy } from "@aao/durability-postgres";
import { inspectProject } from "@aao/framework/project";
import { registerRemoteApprovalRoutes } from "../remote/listener.js";
import { FRAMEWORK_PIN } from "../studio/pin.js";
import { registerStudioApi, studioError } from "../studio/routes.js";
import { registerStudioStatic } from "../studio/static.js";
import { createHostedGate, isAdmitted } from "./gate.js";
import { createOidcFlow } from "./oidc.js";
import { registerAdminRoutes, registerAuthRoutes } from "./routes.js";
import { registerRunsApi } from "./runs-api.js";
import { createSessionManager } from "./sessions.js";
import { authSecret, createTenantRuntime, type TenantRuntime } from "./tenants.js";
import { closeConnectionsOnStop } from "../graceful-close.js";

export interface HostedApp {
  readonly app: FastifyInstance;
  /** Sends the approval links that nobody got yet. Each tenant has its own turn, so a slow webhook delays nobody else. */
  sendWaiting(): Promise<void>;
  close(): Promise<void>;
}

/** The hosted control plane (ADR-052). It has no local token, no demonstration data, and no default tenant or person. */
export async function buildHostedOidcApp(options: { root: string; env: EnvRecord; studioDistRoot?: string; onDatabaseError?: (code: string) => void; onSignInRefused?: (code: string) => void }): Promise<HostedApp> {
  const { root, env } = options;
  const installation = loadHostedInstallation(env);
  const { config } = installation;
  const secret = authSecret(env);
  const clientSecret = config.oidc.clientSecret ? requiredVariable(env, config.oidc.clientSecret) : undefined;
  process.env.AAO_PROJECT_ROOT = root;
  const { manifest } = inspectProject(root, FRAMEWORK_PIN);
  if (!manifest) throw new Error("The project manifest is not readable.");

  const tenancy = createPostgresTenancy({ connectionString: installation.databaseUrl, projectId: installation.databaseProjectId ?? manifest.id, ...(options.onDatabaseError ? { onDatabaseError: options.onDatabaseError } : {}) });
  const tenants = new Map<string, TenantRuntime>();
  try {
    await tenancy.check();
    for (const tenant of config.tenants) tenants.set(tenant.id, await createTenantRuntime({ root, manifest, installation, tenancy, tenant, env, secret }));
  } catch (error) {
    await tenancy.close();
    throw error;
  }

  const directoryOf = (tenantId: string) => tenants.get(tenantId)?.scope.directory;
  const sessions = createSessionManager({ secret, publicOrigin: config.publicOrigin });
  const gate = createHostedGate({ sessions, tenants, directoryOf });
  const secure = config.publicOrigin.startsWith("https:");

  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, requestTimeout: 30_000 });
  closeConnectionsOnStop(app);
  app.addHook("onRequest", async (request, reply) => {
    reply.headers({ "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", ...(secure ? { "strict-transport-security": "max-age=31536000" } : {}) });
    if (request.url.startsWith("/health/")) return;
    if (!isAdmitted(request, config.publicOrigin)) return studioError(reply, 403, "AUTH_ORIGIN", "This address is not served here.");
  });
  app.setErrorHandler((error: { statusCode?: number }, _request, reply) => {
    const status = error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 503;
    void studioError(reply, status, status === 503 ? "HOSTED_UNAVAILABLE" : "STUDIO_INVALID_REQUEST", status === 503 ? "The service is not available. Try again later." : "The request could not be read.");
  });
  app.setNotFoundHandler((_request, reply) => { void studioError(reply, 404, "STUDIO_NOT_FOUND", "Not found."); });

  app.get("/health/live", async () => ({ service: "aao-control-plane", status: "ok" }));
  app.get("/health/ready", async (_request, reply) => {
    try { await tenancy.check(); return { service: "aao-control-plane", status: "ok" }; } catch { return reply.code(503).send({ service: "aao-control-plane", status: "unavailable" }); }
  });
  app.get("/", async (_request, reply) => reply.redirect("/studio", 302));
  registerAuthRoutes(app, { config, sessions, gate, directoryOf, flow: createOidcFlow({ config, logins: tenancy.logins, ...(options.onSignInRefused ? { onRefused: options.onSignInRefused } : {}), ...(clientSecret ? { clientSecret } : {}) }) });
  registerStudioApi(app, gate);
  registerAdminRoutes(app, gate);
  registerRunsApi(app, tenants, directoryOf);
  registerRemoteApprovalRoutes(app, async (request, reply) => {
    const entry = await gate.enter(request, reply);
    if (!entry) return undefined;
    return { remote: entry.tenant.remote, actorId: entry.hosted.member.actorId };
  });
  registerStudioStatic(app, options.studioDistRoot);

  const sending = new Map<string, Promise<void>>();
  return {
    app,
    async sendWaiting() {
      for (const [id, { remote }] of tenants) if (remote && !sending.has(id)) sending.set(id, remote.sendWaiting().catch(() => undefined).finally(() => { sending.delete(id); }));
      await Promise.all(sending.values());
    },
    async close() { await Promise.all(sending.values()); await app.close(); await tenancy.close(); },
  };
}
