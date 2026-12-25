import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitHubIssuesHttpProvider, type GitHubIssuesHttpProviderOptions } from "../src/index.js";
import { searchWords } from "../src/sanitize.js";
import { TOKEN, startGitHubDouble, type GitHubDouble } from "./double.js";

let github: GitHubDouble;
beforeEach(async () => { github = await startGitHubDouble(); });
afterEach(() => github.stop());
const REF = { owner: "acme", repo: "widgets", issueNumber: 7 };
const provider = (over: Partial<GitHubIssuesHttpProviderOptions> = {}) => createGitHubIssuesHttpProvider({ token: TOKEN, allowedRepositories: ["acme/widgets"], baseUrl: github.url, ...over });

describe("reads", () => {
  it("returns one bounded issue, and cleans its text", async () => {
    const issue = github.issue();
    issue.title = "Bad\u202E title\u0007";
    issue.body = `a\r\nb${"x".repeat(9_000)}`;
    const result = await provider().getIssue(REF, {});
    expect(result).toMatchObject({ status: "succeeded", value: { title: "Bad title", state: "open", labels: ["triage"], author: "reporter", isPullRequest: false } });
    if (result.status !== "succeeded") return;
    expect(result.value.body.startsWith("a\nbx")).toBe(true);
    expect(result.value.body).toHaveLength(6_000);
    // The digest covers what was cut off, so a change there is noticed too.
    issue.body += "!";
    expect((await provider().getIssue(REF, {}) as typeof result).value.contentDigest).not.toBe(result.value.contentDigest);
  });

  it("tries a read again after 503, a lost connection, and a short 429", async () => {
    github.fail("GET issue", { status: 503 }, { drop: true });
    expect((await provider().getIssue(REF, {})).status).toBe("succeeded");
    expect(github.count("GET issue")).toBe(3);
    github.fail("GET labels", { status: 429, headers: { "retry-after": "0" } });
    expect((await provider().listLabels(REF, {})).status).toBe("succeeded");
  });

  it("gives up after its attempts, and passes a long wait on at once", async () => {
    github.fail("GET issue", { status: 502 }, { status: 503 }, { status: 504 });
    expect(await provider().getIssue(REF, {})).toEqual({ status: "failed", reason: "unavailable" });
    github.fail("GET issue", { status: 403, headers: { "retry-after": "120" } });
    expect(await provider().getIssue(REF, {})).toEqual({ status: "failed", reason: "rate_limited", retryAfterMs: 120_000 });
    expect(github.count("GET issue")).toBe(4);
  });

  it.each([[401, "unauthorized"], [403, "forbidden"], [404, "not_found"], [410, "not_found"], [301, "not_found"], [422, "rejected"]])("treats %i as final", async (status, reason) => {
    github.fail("GET issue", { status, headers: { location: `${github.url}/repos/evil/other/issues/1` } });
    expect(await provider().getIssue(REF, {})).toEqual({ status: "failed", reason });
    expect(github.state.requests).toHaveLength(1);
  });

  it("reads every page of labels", async () => {
    github.state.labels = Array.from({ length: 150 }, (_, index) => `label-${index}`);
    const result = await provider().listLabels(REF, {});
    expect(result.status === "succeeded" && result.value.length).toBe(150);
  });

  it("searches this repository only, with words that cannot add a qualifier", async () => {
    github.state.others.push({ number: 7, title: "The issue itself", state: "open" });
    expect(searchWords('Crash" repo:evil/other is:pr -label:x checkout')).toEqual(["crash", "repo", "evil", "other", "label", "checkout"].filter((word) => word.length >= 4));
    expect(await provider().searchSimilar(REF, ["checkout"], {})).toEqual({ status: "succeeded", value: [{ number: 3, title: "Checkout crashes on mobile", state: "closed" }] });
    const query = new URL(github.state.requests[0]!.path, github.url).searchParams.get("q")!;
    expect(query.startsWith("repo:acme/widgets is:issue ")).toBe(true);
  });
});

describe("boundaries", () => {
  it("refuses every repository off the list before any request", async () => {
    for (const ref of [{ owner: "acme", repo: "other" }, { owner: "evil", repo: "widgets" }, { owner: "acme", repo: ".." }, { owner: "acme/widgets", repo: "x" }]) {
      expect(await provider().getIssue({ ...ref, issueNumber: 7 }, {})).toEqual({ status: "failed", reason: "forbidden_repository" });
    }
    expect(await provider().createComment({ ...REF, issueNumber: -1 }, "x", {})).toEqual({ status: "failed", reason: "forbidden_repository" });
    expect(github.state.requests).toEqual([]);
    expect((await provider({ allowedRepositories: ["Acme/Widgets"] }).getIssue(REF, {})).status).toBe("succeeded");
  });

  it("refuses an address that would expose the token, and an empty token or list", () => {
    for (const baseUrl of ["http://api.example.com", "https://user:pw@api.example.com", "ftp://localhost", "https://api.example.com?x=1"]) expect(() => provider({ baseUrl })).toThrow(/GitHub API URL/);
    expect(() => provider({ token: "" })).toThrow(/token/);
    expect(() => provider({ token: "a\nb" })).toThrow(/token/);
    expect(() => provider({ allowedRepositories: [] })).toThrow(/allowedRepositories/);
    expect(() => provider({ allowedRepositories: ["*"] })).toThrow(/allowedRepositories/);
  });

  it("stops when the caller gives up", async () => {
    github.fail("GET issue", { delayMs: 5_000 });
    expect(await provider().getIssue(REF, { signal: AbortSignal.timeout(50) })).toEqual({ status: "failed", reason: "unavailable" });
  });
});
