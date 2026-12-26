import type { FastifyInstance } from "fastify";

/**
 * Lets `app.close()` finish when a request is being answered at that moment.
 * Otherwise the client keeps its connection for the next request, and the
 * process waits for more than a minute for a connection that nobody uses.
 */
export function closeConnectionsOnStop(app: FastifyInstance): void {
  let closing = false;
  app.addHook("preClose", async () => { closing = true; });
  app.addHook("onSend", async (_request, reply) => { if (closing) reply.header("connection", "close"); });
}
