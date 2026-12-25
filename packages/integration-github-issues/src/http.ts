import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { GITHUB_ISSUES_LIMITS as LIMITS } from "./limits.js";
import type { GitHubComment, GitHubFailureReason, GitHubIssue, GitHubIssueRef, GitHubIssuesProvider, GitHubProviderContext, GitHubResult, GitHubSimilarIssue } from "./provider.js";
import { rateLimitWaitMs } from "./rate-limit.js";
import { sanitizeIssueText } from "./sanitize.js";

export interface GitHubIssuesHttpProviderOptions {
  token: string;
  /** Exact `owner/repo` names. Every other repository is refused before any request. */
  allowedRepositories: readonly string[];
  /** Default `https://api.github.com`. Plain HTTP is accepted for this computer only. */
  baseUrl?: string;
  /** Upper bound for one HTTP request. Default 15 seconds. */
  requestTimeoutMs?: number;
  /** How often a read is tried in one call. Default 3. Writes are never repeated here. */
  readAttempts?: number;
  fetchImpl?: typeof fetch;
}

/** A longer wait is passed on, so that a worker can do something else in the meantime. */
const MAX_INLINE_WAIT_MS = 5_000;
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

function checkedBase(value: string): string {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("The GitHub API URL must use https.");
  if (url.username || url.password || url.search || url.hash) throw new Error("The GitHub API URL must not contain credentials, a query, or a fragment.");
  return url.href.replace(/\/$/, "");
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const labelNames = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap((item) => (typeof item === "string" ? [item] : isObject(item) && typeof item.name === "string" ? [item.name] : [])) : []);
const comment = (value: unknown): GitHubComment | undefined => (isObject(value) && Number.isSafeInteger(value.id) ? { id: value.id as number, body: text(value.body), url: text(value.html_url) } : undefined);
const failed = (reason: GitHubFailureReason, retryAfterMs?: number) => ({ status: "failed" as const, reason, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
type Answer = GitHubResult<{ body: unknown; date: string | null }>;

export function createGitHubIssuesHttpProvider(options: GitHubIssuesHttpProviderOptions): GitHubIssuesProvider {
  const baseUrl = checkedBase(options.baseUrl ?? "https://api.github.com");
  const { token, fetchImpl = fetch, requestTimeoutMs = 15_000, readAttempts = 3 } = options;
  if (!/^[\x21-\x7E]+$/.test(token)) throw new Error("The GitHub token is missing or contains a character that no token has.");
  if (options.allowedRepositories.length === 0 || !options.allowedRepositories.every((item) => REPOSITORY.test(item))) throw new Error("allowedRepositories needs at least one owner/repo name.");
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1) throw new Error("requestTimeoutMs must be a positive integer.");
  const allowed = new Set(options.allowedRepositories.map((item) => item.toLowerCase()));

  const once = async (method: string, path: string, body: unknown, context: GitHubProviderContext): Promise<Answer> => {
    const interrupted = failed(method === "GET" ? "unavailable" : "outcome_unknown");
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    let response: Response;
    let content: string;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        // A transferred issue answers with a redirect. Following it would leave the allowed repository.
        redirect: "manual",
        signal: context.signal ? AbortSignal.any([context.signal, timeout]) : timeout,
        headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "aao-integration-github-issues", "x-github-api-version": "2022-11-28", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      content = await response.text();
    } catch {
      return interrupted;
    }
    const { status, headers } = response;
    let json: unknown;
    try { json = content === "" ? null : JSON.parse(content); } catch { json = undefined; }
    if (status >= 200 && status < 300) return json === undefined ? failed(method === "GET" ? "malformed" : "outcome_unknown") : { status: "succeeded", value: { body: json, date: headers.get("date") } };
    const waitMs = rateLimitWaitMs(status, headers, isObject(json) ? text(json.message) : "", Date.now());
    if (waitMs !== undefined) return failed("rate_limited", waitMs);
    if (status === 401) return failed("unauthorized");
    if (status === 403) return failed("forbidden");
    if (status === 404 || status === 410 || (status >= 300 && status < 400)) return failed("not_found");
    if (status >= 500 || status === 408) return interrupted;
    return failed("rejected");
  };

  const read = async (path: string, context: GitHubProviderContext): Promise<Answer> => {
    for (let attempt = 1; ; attempt += 1) {
      const answer = await once("GET", path, undefined, context);
      if (answer.status === "succeeded" || (answer.reason !== "unavailable" && answer.reason !== "rate_limited") || attempt >= readAttempts || context.signal?.aborted) return answer;
      const waitMs = answer.retryAfterMs ?? 250 * 2 ** (attempt - 1);
      if (waitMs > MAX_INLINE_WAIT_MS) return answer;
      try { await sleep(waitMs, undefined, { signal: context.signal }); } catch { return answer; }
    }
  };
  /** Labels only: the same call twice has the same result, so an unclear answer is simply not done yet. */
  const repeatable = async (method: string, path: string, body: unknown, context: GitHubProviderContext): Promise<Answer> => {
    const answer = await once(method, path, body, context);
    return answer.status === "failed" && answer.reason === "outcome_unknown" ? failed("unavailable") : answer;
  };
  const within = <T>(ref: GitHubIssueRef, work: (repository: string, issue: string) => Promise<GitHubResult<T>>): Promise<GitHubResult<T>> => {
    const name = `${ref.owner}/${ref.repo}`;
    if (!REPOSITORY.test(name) || !allowed.has(name.toLowerCase()) || ref.repo === "." || ref.repo === ".." || !Number.isSafeInteger(ref.issueNumber) || ref.issueNumber < 1) return Promise.resolve(failed("forbidden_repository"));
    const repository = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
    return work(repository, `${repository}/issues/${ref.issueNumber}`);
  };

  return {
    getIssue: (ref, context) => within<GitHubIssue>(ref, async (_repository, path) => {
      const answer = await read(path, context);
      if (answer.status === "failed") return answer;
      const { body: issue, date } = answer.value;
      if (!isObject(issue) || issue.number !== ref.issueNumber || typeof issue.title !== "string" || typeof issue.state !== "string") return failed("malformed");
      const at = date === null ? Number.NaN : Date.parse(date);
      return { status: "succeeded", value: {
        owner: ref.owner, repo: ref.repo, issueNumber: ref.issueNumber,
        title: sanitizeIssueText(issue.title, LIMITS.maxTitleChars),
        body: sanitizeIssueText(issue.body, LIMITS.maxBodyChars),
        state: issue.state,
        author: isObject(issue.user) ? sanitizeIssueText(issue.user.login, 100) : "",
        labels: labelNames(issue.labels),
        isPullRequest: issue.pull_request !== undefined && issue.pull_request !== null,
        contentDigest: createHash("sha256").update(JSON.stringify([issue.title, text(issue.body)])).digest("hex"),
        observedAt: new Date(Number.isNaN(at) ? Date.now() : at).toISOString(),
      } };
    }),
    listLabels: (ref, context) => within<readonly string[]>(ref, async (repository) => {
      const names: string[] = [];
      for (let page = 1; names.length < LIMITS.maxRepositoryLabels; page += 1) {
        const answer = await read(`${repository}/labels?per_page=100&page=${page}`, context);
        if (answer.status === "failed") return answer;
        if (!Array.isArray(answer.value.body)) return failed("malformed");
        names.push(...labelNames(answer.value.body));
        if (answer.value.body.length < 100) break;
      }
      return { status: "succeeded", value: names.slice(0, LIMITS.maxRepositoryLabels) };
    }),
    searchSimilar: (ref, words, context) => within<readonly GitHubSimilarIssue[]>(ref, async (repository) => {
      if (words.length === 0) return { status: "succeeded", value: [] };
      const query = `repo:${ref.owner}/${ref.repo} is:issue in:title ${words.join(" OR ")}`;
      const answer = await read(`/search/issues?per_page=20&q=${encodeURIComponent(query)}`, context);
      if (answer.status === "failed") return answer;
      if (!isObject(answer.value.body) || !Array.isArray(answer.value.body.items)) return failed("malformed");
      const own = `${baseUrl}${repository}`.toLowerCase();
      const items = answer.value.body.items.flatMap((item): GitHubSimilarIssue[] => (isObject(item) && Number.isSafeInteger(item.number) && item.number !== ref.issueNumber && text(item.repository_url).toLowerCase() === own
        ? [{ number: item.number as number, title: sanitizeIssueText(item.title, LIMITS.maxTitleChars), state: text(item.state) }] : []));
      return { status: "succeeded", value: items.slice(0, LIMITS.maxSimilar) };
    }),
    findComments: (ref, marker, since, context) => within<{ comments: readonly GitHubComment[]; complete: boolean }>(ref, async (_repository, path) => {
      const comments: GitHubComment[] = [];
      for (let page = 1; page <= LIMITS.maxCommentPages; page += 1) {
        const answer = await read(`${path}/comments?per_page=100&page=${page}&since=${encodeURIComponent(since)}`, context);
        if (answer.status === "failed") return answer;
        const items = answer.value.body;
        if (!Array.isArray(items)) return failed("malformed");
        comments.push(...items.flatMap((item) => { const found = comment(item); return found?.body.includes(marker) ? [found] : []; }));
        if (items.length < 100) return { status: "succeeded", value: { comments, complete: true } };
      }
      return { status: "succeeded", value: { comments, complete: false } };
    }),
    addLabels: (ref, labels, context) => within<null>(ref, async (_repository, path) => {
      const answer = await repeatable("POST", `${path}/labels`, { labels }, context);
      return answer.status === "failed" ? answer : { status: "succeeded", value: null };
    }),
    removeLabel: (ref, label, context) => within<null>(ref, async (_repository, path) => {
      const answer = await repeatable("DELETE", `${path}/labels/${encodeURIComponent(label)}`, undefined, context);
      // The label is already gone.
      return answer.status === "failed" && answer.reason !== "not_found" ? answer : { status: "succeeded", value: null };
    }),
    createComment: (ref, body, context) => within<GitHubComment>(ref, async (_repository, path) => {
      const answer = await once("POST", `${path}/comments`, { body }, context);
      if (answer.status === "failed") return answer;
      const created = comment(answer.value.body);
      return created ? { status: "succeeded", value: created } : failed("outcome_unknown");
    }),
  };
}
