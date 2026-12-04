import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { buildApp } from "../src/app.js";
import { createStudioHost } from "../src/studio/project-source.js";
import { createStudioSessionStore } from "../src/studio/session.js";

describe("studio API", () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const headers = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000" };

  async function make() {
    const inspectionSource = await createCanonicalDemoInspectionSource();
    const sessions = createStudioSessionStore();
    app = buildApp({
      inspectionSource,
      studio: createStudioHost({ mode: "demo", inspectionSource }),
      studioSessions: sessions,
    });
    return { app, token: sessions.bootstrapToken };
  }

  async function authenticate(a: FastifyInstance, token: string) {
    const login = await a.inject({
      method: "POST",
      url: "/api/v1/studio/session",
      headers: { ...headers, "content-type": "application/json" },
      payload: { token },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers["set-cookie"] ?? "");
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(JSON.stringify(login.json())).not.toMatch(/token|secret|apiKey/i);
    return { cookie: cookie.split(";")[0]!, session: login.json() };
  }

  it("refuses unauthenticated studio reads", async () => {
    const { app: a } = await make();
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/overview", headers })).statusCode).toBe(401);
  });

  it("refuses a wrong token and never puts credentials in the query string", async () => {
    const { app: a } = await make();
    const denied = await a.inject({
      method: "POST",
      url: "/api/v1/studio/session",
      headers: { ...headers, "content-type": "application/json" },
      payload: { token: "nope" },
    });
    expect(denied.statusCode).toBe(401);
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/session?token=abc", headers })).statusCode).toBe(401);
  });

  it("serves demo project evidence after a server-issued session", async () => {
    const { app: a, token } = await make();
    const { cookie } = await authenticate(a, token);
    const authed = { ...headers, cookie };
    const project = await a.inject({ method: "GET", url: "/api/v1/studio/project", headers: authed });
    expect(project.statusCode).toBe(200);
    expect(project.json().dataClass).toBe("demonstration");
    expect(project.json().evidenceKind).toBe("demonstration_fixture");
    expect(project.json().liveProviderVerification).toBe("NOT_VERIFIED");
    const overview = await a.inject({ method: "GET", url: "/api/v1/studio/overview", headers: authed });
    expect(overview.json().metrics.find((item: { id: string }) => item.id === "unresolvedExternal").value).toBeNull();
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/workflows", headers: authed })).json().workflows.length).toBeGreaterThan(0);
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/runs", headers: authed })).statusCode).toBe(200);
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/approvals", headers: authed })).statusCode).toBe(200);
  });

  it("refuses cross-origin and mutating inspection", async () => {
    const { app: a, token } = await make();
    const { cookie } = await authenticate(a, token);
    expect((await a.inject({
      method: "GET",
      url: "/api/v1/studio/overview",
      headers: { host: "evil.example", cookie },
    })).statusCode).toBe(403);
    expect((await a.inject({
      method: "GET",
      url: "/api/v1/studio/overview",
      headers: { ...headers, origin: "https://evil.example", cookie },
    })).statusCode).toBe(403);
    expect((await a.inject({
      method: "DELETE",
      url: "/api/v1/studio/runs/run.northstar.cr.001",
      headers: { ...headers, cookie },
    })).statusCode).toBe(404);
    expect((await a.inject({
      method: "POST",
      url: "/api/v1/studio/approvals",
      headers: { ...headers, cookie, "content-type": "application/json" },
      payload: { decision: "approved" },
    })).statusCode).toBe(404);
  });

  it("does not accept a browser-supplied project path", async () => {
    const { app: a, token } = await make();
    const { cookie } = await authenticate(a, token);
    const res = await a.inject({
      method: "GET",
      url: "/api/v1/studio/project?root=/etc/passwd",
      headers: { ...headers, cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().projectId).toBe("aao.demo");
  });
});
