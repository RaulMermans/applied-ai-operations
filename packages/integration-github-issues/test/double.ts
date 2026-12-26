import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** One scripted answer. `apply` performs the write first, as if only the answer was lost. */
export interface Fault { readonly status?: number; readonly headers?: Record<string, string>; readonly body?: unknown; readonly drop?: boolean; readonly apply?: boolean; readonly delayMs?: number }
export interface DoubleIssue { number: number; title: string; body: string; state: string; labels: string[]; pull_request?: object }
export const TOKEN = "test-token-for-the-double";

/** A local stand-in for the GitHub REST endpoints the adapter uses. It is not GitHub, and proves nothing about it. */
export async function startGitHubDouble(repository = "acme/widgets", token = TOKEN) {
  const state = {
    issues: new Map<number, DoubleIssue>([[7, { number: 7, title: "Checkout crashes with a 500 error", body: "Since the last release every checkout fails.\nSteps: add an item, press pay.", state: "open", labels: ["triage"] }]]),
    labels: ["bug", "enhancement", "documentation", "question", "needs-info", "security", "triage", "priority:p0", "priority:p1", "priority:p2", "priority:p3"],
    others: [{ number: 3, title: "Checkout crashes on mobile", state: "closed" }],
    comments: [] as { id: number; body: string; html_url: string; issue: number }[],
    requests: [] as { method: string; path: string; authorization?: string; body?: unknown }[],
    /** Requests with another token. */
    refused: 0,
    /** The next answers, by `METHOD kind`, for example `POST comments`. */
    faults: new Map<string, Fault[]>(),
    /** Decides per request and before `faults`, for tests with many issues. */
    plan: undefined as ((key: string, issue: number) => Fault | undefined) | undefined,
  };
  const fail = (key: string, ...faults: Fault[]) => { state.faults.set(key, [...(state.faults.get(key) ?? []), ...faults]); };
  const count = (key: string) => state.requests.filter((item) => `${item.method} ${kindOf(item.path)}` === key).length;
  const kindOf = (path: string) => {
    const { pathname } = new URL(path, "http://double");
    if (pathname === "/search/issues") return "search";
    if (/\/issues\/\d+$/.test(pathname)) return "issue";
    if (/\/issues\/\d+\/comments$/.test(pathname)) return "comments";
    if (/\/issues\/\d+\/labels/.test(pathname)) return "issue-labels";
    return pathname.endsWith("/labels") ? "labels" : "other";
  };
  const read = async (request: IncomingMessage) => { let body = ""; for await (const chunk of request) body += String(chunk); return body === "" ? undefined : JSON.parse(body) as unknown; };
  const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { response.writeHead(status, { "content-type": "application/json", ...headers }); response.end(status === 204 ? undefined : JSON.stringify(body)); };

  const handle = (method: string, url: URL, kind: string, body: unknown): [number, unknown] => {
    if (kind === "search") return [200, { items: state.others.map((item) => ({ ...item, repository_url: `${origin()}/repos/${repository}` })) }];
    if (!url.pathname.startsWith(`/repos/${repository}/`)) return [404, { message: "Not Found" }];
    const page = Number(url.searchParams.get("page") ?? 1);
    const paged = <T>(items: T[]) => items.slice((page - 1) * 100, page * 100);
    if (kind === "labels") return [200, paged(state.labels).map((name) => ({ name }))];
    const number = Number(/\/issues\/(\d+)/.exec(url.pathname)?.[1]);
    const issue = state.issues.get(number);
    if (!issue) return [404, { message: "Not Found" }];
    if (kind === "issue") return [200, { ...issue, user: { login: "reporter" }, labels: issue.labels.map((name) => ({ name })) }];
    if (kind === "issue-labels" && method === "POST") {
      for (const name of (body as { labels: string[] }).labels) if (!issue.labels.includes(name)) issue.labels.push(name);
      return [200, issue.labels.map((name) => ({ name }))];
    }
    if (kind === "issue-labels" && method === "DELETE") {
      const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
      if (!issue.labels.includes(name)) return [404, { message: "Label does not exist" }];
      issue.labels = issue.labels.filter((item) => item !== name);
      return [200, []];
    }
    if (kind === "comments" && method === "GET") return [200, paged(state.comments.filter((item) => item.issue === number))];
    if (kind === "comments" && method === "POST") {
      const id = 1000 + state.comments.length;
      const created = { id, body: (body as { body: string }).body, html_url: `https://github.invalid/${repository}/issues/${number}#issuecomment-${id}`, issue: number };
      state.comments.push(created);
      return [201, created];
    }
    return [404, { message: "Not Found" }];
  };
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, "http://double");
      const method = request.method!;
      const kind = kindOf(request.url!);
      const body = await read(request);
      state.requests.push({ method, path: request.url!, authorization: request.headers.authorization, ...(body === undefined ? {} : { body }) });
      if (request.headers.authorization !== `Bearer ${token}`) { state.refused += 1; return send(response, 401, { message: "Bad credentials" }); }
      const fault = state.plan?.(`${method} ${kind}`, Number(/\/issues\/(\d+)/.exec(url.pathname)?.[1])) ?? state.faults.get(`${method} ${kind}`)?.shift();
      if (fault) {
        if (fault.apply) handle(method, url, kind, body);
        if (fault.delayMs) await new Promise((done) => setTimeout(done, fault.delayMs));
        if (fault.drop) return request.socket.destroy();
        return send(response, fault.status ?? 500, fault.body ?? { message: "scripted" }, fault.headers);
      }
      const [status, answer] = handle(method, url, kind, body);
      return send(response, status, answer);
    })().catch(() => response.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, fail, count, url: origin(), repository, issue: () => state.issues.get(7)!, stop: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}
export type GitHubDouble = Awaited<ReturnType<typeof startGitHubDouble>>;
