import { afterEach, describe, expect, it, vi } from "vitest";
import { api, StudioApiError } from "../src/api";
import { failure, session, stubFetch } from "./support";

afterEach(() => vi.unstubAllGlobals());

const caught = (promise: Promise<unknown>) => promise.then(() => { throw new Error("expected a rejection"); }, (error: unknown) => error as StudioApiError);

describe("Studio API client failures", () => {
  it("carries the server's status and bounded message", async () => {
    stubFetch({ "GET /runs/run.1": () => failure(404, "INSPECTION_NOT_FOUND", "Run was not found") });
    const error = await caught(api.run("run.1"));
    expect(error).toBeInstanceOf(StudioApiError);
    expect(error).toMatchObject({ status: 404, message: "Run was not found" });
  });

  it("reports an unreadable or empty error body without leaking it or throwing a SyntaxError", async () => {
    stubFetch({ "GET /project": () => new Response("<html>secret upstream page</html>", { status: 502 }), "GET /overview": () => new Response("", { status: 500 }) });
    const html = await caught(api.project());
    expect(html).toBeInstanceOf(StudioApiError);
    expect(html.status).toBe(502);
    expect(html.message).not.toContain("secret");
    expect(await caught(api.overview())).toMatchObject({ status: 500 });
  });

  it("passes a network failure through as something other than an API answer", async () => {
    stubFetch({ "GET /project": () => { throw new TypeError("Failed to fetch"); } });
    expect(await caught(api.project())).not.toBeInstanceOf(StudioApiError);
  });

  it("sends the session CSRF token on mutations and escapes identifiers", async () => {
    const calls = stubFetch({ "GET /session": session({ csrfToken: "csrf-42" }), "POST /approvals/a%2Fb/resolve": { status: "rejected" } });
    await api.session();
    await api.resolveApproval("a/b", "rejected", "fp");
    expect(new Headers(calls[1]!.init!.headers).get("x-aao-studio-csrf")).toBe("csrf-42");
  });
});
