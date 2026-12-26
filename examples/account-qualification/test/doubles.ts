import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Local HTTP doubles for EspoCRM, Ollama, and a reviewer webhook. They let the
 * real HTTP adapters run without a provider. Nothing here is live evidence.
 */
type Reply = { status: number; body?: string; delayMs?: number; applyFirst?: boolean; hangUp?: boolean; /** The network holds the request this long. Then the server handles it as usual. */ arriveAfterMs?: number };
const read = async (request: IncomingMessage) => { let body = ""; for await (const chunk of request) body += String(chunk); return body; };
const listen = async (server: Server) => { await new Promise<void>((done) => server.listen(0, "127.0.0.1", done)); return `http://127.0.0.1:${(server.address() as AddressInfo).port}`; };
const close = (server: Server) => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); });

async function answer(response: ServerResponse, reply: Reply) {
  if (reply.hangUp) { response.destroy(); return; }
  if (reply.delayMs) await new Promise((done) => setTimeout(done, reply.delayMs));
  response.writeHead(reply.status, { "content-type": "application/json" }).end(reply.body ?? "{}");
}

/** Follows the EspoCRM 10 behaviour checked against a real server: `X-Version-Number` guards a PUT, a stale one is 409. */
export async function startEspoDouble(apiKey = "test-key") {
  const account = { id: "acc001", name: "Northwind Labs", type: "Customer", industry: "Software", website: "", description: "Signed a reseller agreement.", versionNumber: 4 };
  /** `others` holds more accounts by ID. `account` stays the one that most tests use. */
  const state = { account, others: {} as Record<string, typeof account>, puts: 0, applied: 0, /** Requests that used another key. */ refused: 0, nextPuts: [] as Reply[], nextGets: [] as Reply[], /** Decides per request and before the lists above, for tests with many accounts. */ plan: undefined as ((method: string, id: string) => Reply | undefined) | undefined };
  const server = createServer((request, response) => {
    void (async () => {
      const body = await read(request);
      const id = decodeURIComponent((request.url ?? "").split("?")[0]!.split("/").at(-1)!);
      const current = () => state.others[id] ?? state.account;
      if (request.headers["x-api-key"] !== apiKey) { state.refused += 1; return answer(response, { status: 401 }); }
      if (request.method === "GET") {
        const forced = state.plan?.("GET", id) ?? state.nextGets.shift();
        return answer(response, forced ?? { status: 200, body: JSON.stringify(current()) });
      }
      state.puts += 1;
      const forced = state.plan?.("PUT", id) ?? state.nextPuts.shift();
      if (forced?.arriveAfterMs) await new Promise((done) => setTimeout(done, forced.arriveAfterMs));
      else if (forced && !forced.applyFirst) return answer(response, forced);
      if (Number(request.headers["x-version-number"]) !== current().versionNumber) return answer(response, { status: 409 });
      const next = { ...current(), ...(JSON.parse(body) as { type: string }), versionNumber: current().versionNumber + 1 };
      if (id in state.others) state.others[id] = next; else state.account = next;
      state.applied += 1;
      return answer(response, forced && !forced.arriveAfterMs ? forced : { status: 200, body: JSON.stringify(next) });
    })();
  });
  return { state, url: await listen(server), close: () => close(server) };
}

export const GOOD_ASSESSMENT = { decision: "update", qualificationType: "Partner", rationale: "Signed agreement.", groundedFieldNames: ["description"], insufficientEvidence: false, contradictoryEvidence: false };

export async function startModelDouble() {
  const state = { calls: 0, requests: [] as Record<string, unknown>[], next: undefined as Reply | undefined };
  const server = createServer((request, response) => {
    void (async () => {
      state.requests.push(JSON.parse(await read(request)) as Record<string, unknown>);
      state.calls += 1;
      return answer(response, state.next ?? { status: 200, body: chat(JSON.stringify(GOOD_ASSESSMENT)) });
    })();
  });
  return { state, url: await listen(server), close: () => close(server) };
}
export const chat = (content: unknown) => JSON.stringify({ message: { role: "assistant", content }, done: true });

export async function startWebhookDouble() {
  const state = { received: [] as { headers: IncomingMessage["headers"]; body: string }[], status: 200, delayMs: 0 };
  const server = createServer((request, response) => {
    void (async () => { state.received.push({ headers: request.headers, body: await read(request) }); if (state.delayMs) await new Promise((done) => setTimeout(done, state.delayMs)); return answer(response, { status: state.status }); })();
  });
  return { state, url: `${await listen(server)}/hook/SECRETPATH`, close: () => close(server) };
}
