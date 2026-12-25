import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { JobRunner } from "./runner.js";

/** The claim loop is stuck if it made no successful or failed attempt for this long. */
const STALL_MS = 60_000;

/**
 * `/livez`: the claim loop still turns, or keeps failing in a way that a
 * restart would not fix. `/readyz`: the worker can claim jobs now. The
 * answers hold no Run data.
 */
export async function startHealthServer(options: { host: string; port: number; runner: Pick<JobRunner, "status">; check: () => Promise<void> }): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    void (async () => {
      const send = (status: number, body: Record<string, unknown>) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body)); };
      const { stopping, active, claimFailures, lastPollAt } = options.runner.status();
      if (request.method !== "GET") return send(405, { status: "method_not_allowed" });
      if (request.url === "/livez") {
        const live = stopping || claimFailures > 0 || Date.now() - lastPollAt < STALL_MS;
        return send(live ? 200 : 503, { status: live ? "live" : "stalled" });
      }
      if (request.url === "/readyz") {
        if (stopping) return send(503, { status: "stopping", active });
        try { await options.check(); } catch { return send(503, { status: "database_unavailable", active }); }
        // The worker may have begun to stop while the database answered.
        if (options.runner.status().stopping) return send(503, { status: "stopping", active });
        return send(200, { status: "ready", active });
      }
      return send(404, { status: "not_found" });
    })();
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port, options.host, resolve); });
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
