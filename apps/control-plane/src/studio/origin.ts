import type { FastifyRequest } from "fastify";

/** Exact Studio origin: scheme, hostname, and port. Loopback class matching is not enough. */
export function studioOrigin(host: string, port: number): string {
  return `http://${host}:${port}`;
}

export function hostHeaderForOrigin(origin: string): string {
  const url = new URL(origin);
  if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443") || url.port === "") {
    return url.hostname;
  }
  return `${url.hostname}:${url.port}`;
}

export function isExactStudioOrigin(request: FastifyRequest, allowedOrigin: string): boolean {
  const expectedHost = hostHeaderForOrigin(allowedOrigin);
  const host = request.headers.host;
  if (typeof host !== "string" || host.toLowerCase() !== expectedHost.toLowerCase()) return false;
  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== allowedOrigin) return false;
  return true;
}
