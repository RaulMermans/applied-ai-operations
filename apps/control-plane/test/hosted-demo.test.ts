import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildHostedDemoApp, hostedPort } from "../src/studio/hosted-demo.js";

describe("hosted read-only fixture boundary", () => {
  let app: FastifyInstance;
  beforeAll(async () => { app = await buildHostedDemoApp(process.cwd()); });
  afterAll(async () => { await app?.close(); });

  it("uses the assigned port and refuses invalid ports", () => {
    expect(hostedPort(undefined)).toBe(8080);
    expect(hostedPort("9000")).toBe(9000);
    for (const invalid of ["0", "65536", "abc", "8.5", ""]) expect(() => hostedPort(invalid)).toThrow();
  });

  it("serves independent visitors without cookies, tokens or local credentials", async () => {
    for (const cookie of ["", "aao_studio_sid=untrusted"]) {
      const session = await app.inject({ url: "/api/v1/studio/session", headers: { host: "demo.example", cookie } });
      expect(session.statusCode).toBe(200);
      expect(session.headers["set-cookie"]).toBeUndefined();
      expect(session.json()).toMatchObject({
        boundHost: "hosted-demo",
        identity: { authority: "inspect" },
        capabilities: { inspect: true, execute: false, resolveApprovals: false },
        dataClass: "demonstration",
      });
    }
    const project = await app.inject("/api/v1/studio/project");
    expect(project.statusCode).toBe(200);
    expect(project.json()).toMatchObject({ dataClass: "demonstration", operations: { enabled: false } });
    const workflows = await app.inject("/api/v1/studio/workflows");
    expect(workflows.statusCode).toBe(200);
    expect(workflows.json().workflows.length).toBeGreaterThan(0);
    expect((await app.inject("/api/v1/studio/overview")).statusCode).toBe(200);
  });

  it("registers no mutations, regardless of spoofed cookie or CSRF header", async () => {
    for (const url of [
      "/api/v1/studio/session", "/api/v1/studio/session/revoke",
      "/api/v1/studio/workflows/test/runs", "/api/v1/studio/runs/test/resume",
      "/api/v1/studio/runs/test/cancel", "/api/v1/studio/approvals/test/resolve",
      "/api/v1/studio/evaluations/runtime-foundation/run",
    ]) {
      expect(app.hasRoute({ method: "POST", url })).toBe(false);
      const result = await app.inject({ method: "POST", url, headers: { cookie: "aao_studio_sid=fake", "x-aao-studio-csrf": "hosted-demo-read-only" }, payload: {} });
      expect([404, 405]).toContain(result.statusCode);
    }
    expect(app.hasRoute({ method: "POST", url: "/api/v1/studio/workflows/:id/runs" })).toBe(false);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/studio/approvals/:id/resolve" })).toBe(false);
    expect((await app.inject("/api/v1/inspection/overview")).statusCode).toBe(404);
  });

  it("allows entry from an external portfolio link but denies cross-origin API reads", async () => {
    expect((await app.inject({ url: "/", headers: { "sec-fetch-site": "cross-site" } })).statusCode).toBe(302);
    const denied = await app.inject({ url: "/api/v1/studio/session", headers: { host: "demo.example", origin: "https://other.example", "sec-fetch-site": "cross-site" } });
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await app.inject("/health/ready")).statusCode).toBe(200);
  });
});
