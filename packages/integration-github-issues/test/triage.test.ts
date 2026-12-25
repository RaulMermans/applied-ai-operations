import type { JsonObject, ToolHandlerContext } from "@aao/framework";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitHubIssuesHttpProvider, createGitHubIssuesTools, issueResourceId, type GitHubIssue, type TriageArguments } from "../src/index.js";
import { triageMarker } from "../src/triage.js";
import { TOKEN, startGitHubDouble, type Fault, type GitHubDouble } from "./double.js";

let github: GitHubDouble;
let args: TriageArguments;
const REF = { owner: "acme", repo: "widgets", issueNumber: 7 };
const tools = () => createGitHubIssuesTools({ provider: createGitHubIssuesHttpProvider({ token: TOKEN, allowedRepositories: ["acme/widgets"], baseUrl: github.url, requestTimeoutMs: 400 }) });
const context = (over: Partial<TriageArguments> = {}, toolExecutionId = "tool.one") => ({ toolExecutionId, tool: { id: "github.issue.apply_triage", version: "1.0.0" }, input: { arguments: { ...args, ...over } } }) as unknown as ToolHandlerContext;
const apply = (over?: Partial<TriageArguments>, id?: string) => tools().applyTriage.handler.execute(context(over, id));
const check = (over?: Partial<TriageArguments>, id?: string) => tools().applyTriage.handler.reconcile!(context(over, id));

beforeEach(async () => {
  github = await startGitHubDouble();
  const read = await tools().getIssue.handler.execute({ toolExecutionId: "tool.read", tool: { id: "x", version: "1.0.0" }, input: REF });
  const { issue } = (read as unknown as { output: { issue: GitHubIssue } }).output;
  args = { actionType: "apply_triage", ...REF, issueDigest: issue.contentDigest, observedAt: issue.observedAt, previous: { priority: null, labels: ["triage"] }, priority: "p1", labels: ["bug"], commentBody: "Thanks. We can reproduce this." };
  github.state.requests.length = 0;
});
afterEach(() => github.stop());

describe("an approved triage", () => {
  it("sets the labels, then posts one comment that ends with its marker", async () => {
    expect(await apply()).toMatchObject({ ok: true, output: { verified: true, reconciled: false, commentId: 1000, labels: ["bug"], priority: "p1" } });
    expect(github.issue().labels).toEqual(["triage", "priority:p1", "bug"]);
    expect(github.state.comments.map((item) => item.body)).toEqual([`${args.commentBody}\n\n${triageMarker("tool.one", args)}`]);
    expect(github.state.requests.filter((item) => item.method !== "GET").map((item) => item.path.split("/").at(-1))).toEqual(["labels", "comments"]);
  });

  it("replaces only the priority that the reviewer saw", async () => {
    github.issue().labels.push("priority:p3");
    await apply({ previous: { priority: "p3", labels: [] } });
    expect(github.issue().labels).toEqual(["triage", "priority:p1", "bug"]);
  });

  it("run a second time, finds its own comment and sends nothing", async () => {
    await apply();
    github.state.requests.length = 0;
    expect(await apply()).toMatchObject({ ok: true, output: { reconciled: true, commentId: 1000 } });
    expect(github.state.requests.every((item) => item.method === "GET")).toBe(true);
    expect(github.state.comments).toHaveLength(1);
  });

  it("of another Run, or with another text, is another comment", async () => {
    await apply();
    await apply({}, "tool.two");
    await apply({ commentBody: "Something else." });
    expect(github.state.comments).toHaveLength(3);
  });
});

describe("a write that must not happen", () => {
  const untouched = () => { expect(github.state.comments).toEqual([]); expect(github.state.requests.some((item) => item.method !== "GET")).toBe(false); };
  it.each([
    ["the text changed", () => { github.issue().body += " More."; }, "PRECONDITION_FAILED"],
    ["the issue was closed", () => { github.issue().state = "closed"; }, "PRECONDITION_FAILED"],
    ["it is a pull request", () => { github.issue().pull_request = {}; }, "PRECONDITION_FAILED"],
    ["a label is gone", () => { github.state.labels = github.state.labels.filter((item) => item !== "bug"); }, "LABEL_NOT_FOUND"],
    ["the issue is gone", () => { github.state.issues.clear(); }, "NOT_FOUND"],
  ])("because %s", async (_name, change, code) => {
    change();
    expect(await apply()).toEqual({ ok: false, code });
    untouched();
  });

  it.each([
    ["a forged marker", { commentBody: "Hi <!-- aao-triage:0000 -->" }],
    ["an empty comment", { commentBody: " \n" }],
    ["an unknown priority", { priority: "p9" as never }],
    ["another action", { actionType: "close" as never }],
  ])("because of %s", async (_name, over) => {
    expect(await apply(over)).toEqual({ ok: false, code: "INVALID_TRIAGE" });
    expect(github.state.requests).toEqual([]);
  });
});

describe("faults while the comment is sent", () => {
  const COMMENT = "POST comments";
  const unclear: [string, Fault][] = [["503", { status: 503 }], ["502", { status: 502 }], ["a lost connection", { drop: true }], ["a timeout", { delayMs: 900 }]];

  it.each(unclear)("%s after GitHub stored it: the marker confirms it, and nothing is sent again", async (_name, fault) => {
    github.fail(COMMENT, { ...fault, apply: true });
    expect(await apply()).toEqual({ ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await check()).toMatchObject({ status: "applied", output: { verified: true, reconciled: true } });
    expect(await apply()).toMatchObject({ ok: true, output: { reconciled: true } });
    expect(github.count(COMMENT)).toBe(1);
    expect(github.state.comments).toHaveLength(1);
  });

  it.each(unclear)("%s before GitHub stored it: not applied, and never called retryable", async (_name, fault) => {
    github.fail(COMMENT, fault);
    const result = await apply();
    expect(result).toEqual({ ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" });
    expect(await check()).toEqual({ status: "not_applied" });
    expect(github.count(COMMENT)).toBe(1);
  });

  it("a rate limit is a refusal that may be retried after GitHub's own delay", async () => {
    github.fail(COMMENT, { status: 429, headers: { "retry-after": "17" } });
    expect(await apply()).toEqual({ ok: false, code: "RATE_LIMITED", retryable: true, retryAfterMs: 17_000 });
    expect(await apply()).toMatchObject({ ok: true });
    expect(github.state.comments).toHaveLength(1);
  });

  it.each([[401], [403], [404], [422]])("%i is final, and the code says that the labels were already set", async (status) => {
    github.fail(COMMENT, { status });
    expect(await apply()).toEqual({ ok: false, code: "LABELS_SET_COMMENT_REFUSED" });
    // Nothing is left to set the second time, so the plain reason shows.
    github.fail(COMMENT, { status: 422 });
    expect(await apply()).toEqual({ ok: false, code: "PROVIDER_REJECTED" });
  });

  it("an answer that is no comment leaves the outcome open", async () => {
    github.fail(COMMENT, { status: 201, body: { id: 5, body: "something else" } });
    expect(await apply()).toEqual({ ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" });
  });
});

describe("faults before the comment", () => {
  it.each(["GET issue", "GET comments", "POST issue-labels"])("%s: may be retried, because no comment was sent", async (key) => {
    github.fail(key, { status: 503 }, { status: 503 }, { status: 503 });
    expect(await apply()).toEqual({ ok: false, code: "UNAVAILABLE", retryable: true });
    expect(github.count("POST comments")).toBe(0);
    github.state.faults.clear();
    expect(await apply()).toMatchObject({ ok: true });
    expect(github.issue().labels).toEqual(["triage", "priority:p1", "bug"]);
  });

  it("401 is final", async () => {
    github.fail("GET comments", { status: 401 });
    expect(await apply()).toEqual({ ok: false, code: "PROVIDER_UNAUTHORIZED" });
  });
});

describe("a marker that proves nothing", () => {
  it("leaves the outcome open if someone changed the comment, or there are two", async () => {
    await apply();
    github.state.comments[0]!.body = `Edited.\n\n${triageMarker("tool.one", args)}`;
    expect(await check()).toEqual({ status: "indeterminate" });
    expect(await apply()).toEqual({ ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" });
    github.state.comments = [0, 1].map((id) => ({ id, issue: 7, html_url: "", body: `${args.commentBody}\n\n${triageMarker("tool.one", args)}` }));
    expect(await check()).toEqual({ status: "indeterminate" });
  });

  it("leaves the outcome open if there are too many comments, or they cannot be read", async () => {
    github.state.comments = Array.from({ length: 1_000 }, (_, id) => ({ id, issue: 7, html_url: "", body: "noise" }));
    expect(await check()).toEqual({ status: "indeterminate" });
    github.fail("GET comments", { status: 503 }, { status: 503 }, { status: 503 });
    expect(await check()).toEqual({ status: "indeterminate" });
    expect(github.count("POST comments")).toBe(0);
  });
});

describe("the name of an issue", () => {
  it("is always a valid AAO identifier, and never the same for two repositories", () => {
    const names = ["widgets", "wid.gets", "wid_gets", ".github", "a--b", "a-b", "a-b-"].map((repo) => issueResourceId({ owner: "acme", repo, issueNumber: 7 }));
    expect(names[0]).toBe("acme:widgets:7");
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-zA-Z0-9]+(?:[._:-][a-zA-Z0-9]+)*$/);
  });
});

describe("read Tools", () => {
  it("go on without the search if it is limited, and say so", async () => {
    github.fail("GET search", { status: 403, headers: { "retry-after": "60" } });
    const run = (input: JsonObject) => tools().similarIssues.handler.execute({ toolExecutionId: "tool.s", tool: { id: "x", version: "1.0.0" }, input });
    expect(await run({ ...REF, title: "Checkout crashes" })).toEqual({ ok: true, output: { available: false, issues: [], untrusted: true } });
    expect(await run({ ...REF, title: "Checkout crashes" })).toMatchObject({ ok: true, output: { available: true, issues: [{ number: 3 }] } });
  });
});
