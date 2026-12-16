import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

export const STUDIO_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function safeFile(root: string, urlPath: string): string | undefined {
  const decoded = decodeURIComponent(urlPath.split("?")[0] ?? "");
  const relativePath = decoded.replace(/^\/studio\/?/, "");
  const candidate = resolve(root, relativePath);
  const rel = relative(root, candidate);
  if (rel.startsWith("..") || rel.startsWith(`..${sep}`) || normalize(rel).includes(`..${sep}`)) return undefined;
  return candidate;
}

function sendFile(reply: FastifyReply, file: string): FastifyReply {
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  return reply
    .header("content-type", type)
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", STUDIO_CSP)
    .header("cache-control", extname(file) === ".html" ? "no-store" : "public, max-age=60")
    .send(createReadStream(file));
}

export function registerStudioStatic(app: FastifyInstance, distRoot: string | undefined): void {
  app.get("/favicon.ico", async (_request, reply) => {
    if (!distRoot) return reply.code(404).send();
    const icon = join(distRoot, "favicon.ico");
    if (!existsSync(icon)) return reply.code(404).send();
    return sendFile(reply, icon);
  });

  app.get("/studio", async (_request, reply) => {
    if (!distRoot) return reply.code(503).send({ error: { code: "STUDIO_FRONTEND_UNAVAILABLE", message: "Studio frontend is not built." } });
    const index = join(distRoot, "index.html");
    if (!existsSync(index)) return reply.code(503).send({ error: { code: "STUDIO_FRONTEND_UNAVAILABLE", message: "Studio frontend is not built." } });
    return sendFile(reply, index);
  });

  app.get("/studio/*", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!distRoot) return reply.code(503).send({ error: { code: "STUDIO_FRONTEND_UNAVAILABLE", message: "Studio frontend is not built." } });
    const candidate = safeFile(distRoot, request.url);
    if (candidate && existsSync(candidate) && statSync(candidate).isFile()) return sendFile(reply, candidate);
    const index = join(distRoot, "index.html");
    if (!existsSync(index)) return reply.code(503).send({ error: { code: "STUDIO_FRONTEND_UNAVAILABLE", message: "Studio frontend is not built." } });
    return sendFile(reply, index);
  });
}
