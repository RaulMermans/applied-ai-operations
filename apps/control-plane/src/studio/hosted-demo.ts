import Fastify, { type FastifyInstance } from "fastify";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { createStudioHost } from "./project-source.js";
import { registerStudioRoutes } from "./routes.js";
import { registerStudioStatic } from "./static.js";
import { createStudioSessionStore } from "./session.js";
import { resolveEvalRoot } from "./evaluations.js";
import { resolve } from "node:path";
import { closeConnectionsOnStop } from "../graceful-close.js";

/** A separate, stateless fixture-only HTTP surface. Never load a trusted project. */
export async function buildHostedDemoApp(cwd: string): Promise<FastifyInstance> {
  const inspectionSource = await createCanonicalDemoInspectionSource({ includeExtendedRuns: true });
  const host = createStudioHost({
    mode: "demo",
    inspectionSource,
    evalRoot: resolveEvalRoot(cwd),
  });
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024, requestTimeout: 30_000 });
  closeConnectionsOnStop(app);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    if (request.method !== "GET" && request.method !== "HEAD") {
      return reply.code(405).header("allow", "GET, HEAD").send({ error: { code: "HOSTED_DEMO_READ_ONLY", message: "Hosted demo accepts reads only." } });
    }
  });
  app.get("/", async (_request, reply) => reply.redirect("/studio"));
  app.get("/health/live", async () => ({ service: "aao-hosted-demo", status: "ok" }));
  app.get("/health/ready", async () => ({ service: "aao-hosted-demo", status: "ok" }));
  // The local credential store is never issued or read in hosted mode.
  registerStudioRoutes(app, host, createStudioSessionStore(), true);
  registerStudioStatic(app, resolve(cwd, "apps/studio/dist"));
  return app;
}

export function hostedPort(value: string | undefined): number {
  const port = value ?? "8080";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error("Invalid PORT");
  return Number(port);
}
