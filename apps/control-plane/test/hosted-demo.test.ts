import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { createStudioHost } from "../src/studio/project-source.js";
import { registerStudioRoutes } from "../src/studio/routes.js";
import { createStudioSessionStore } from "../src/studio/session.js";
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

  it("serves the Studio page and the Run evidence it renders without any token", async () => {
    const page = await app.inject({ url: "/studio", headers: { host: "demo.example" } });
    // 503 only when the frontend has not been built; access is never refused.
    expect([200, 503]).toContain(page.statusCode);
    const runs = await app.inject("/api/v1/studio/runs");
    const statuses = (runs.json().runs as { status: string }[]).map((run) => run.status);
    expect(statuses).toContain("WAITING_FOR_APPROVAL");
    expect(statuses).not.toContain("WAITING");
    const runId = runs.json().runs[0].runId as string;
    const detail = await app.inject(`/api/v1/studio/runs/${runId}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ evidenceKind: "demonstration_fixture", summary: { runId } });
    expect((await app.inject("/api/v1/studio/runs/run.northstar.cr.001")).json().advanced.nodes.length).toBeGreaterThan(0);
    expect((await app.inject("/api/v1/studio/companies")).json().companies).toHaveLength(2);
    expect((await app.inject("/api/v1/studio/companies/northstar-commerce/packs/aao.company-research@1.0.0/readiness")).statusCode).toBe(200);
  });

  it("shows a labelled sample workspace and an outbox nobody can edit", async () => {
    const sample = await app.inject("/api/v1/studio/runs/run.northstar.cr.001/workspace");
    expect(sample.statusCode).toBe(200);
    expect(sample.json().workspace.artifacts.map((item: { name: string }) => item.name)).toEqual(["brief.md", "findings.json", "proposed-crm-update.json"]);
    expect(sample.json().workspace.artifacts[0].content).toMatch(/Sample content\. No agent produced this file/);
    expect(sample.json().outbox[0]).toMatchObject({ evidence: "unavailable", editable: [], changes: [{ proposed: "Partner", approved: "Reseller" }] });
  });

  it("registers no mutations, regardless of spoofed cookie or CSRF header", async () => {
    for (const url of [
      "/api/v1/studio/session", "/api/v1/studio/session/revoke",
      "/api/v1/studio/workflows/test/runs", "/api/v1/studio/runs/test/resume",
      "/api/v1/studio/runs/test/cancel", "/api/v1/studio/approvals/test/resolve", "/api/v1/studio/approvals/test/edit-and-approve",
      "/api/v1/studio/approvals/test/request-remote", "/api/v1/studio/runs/test/retry-external", "/api/v1/remote/preview", "/api/v1/remote/decision",
      "/api/v1/studio/evaluations/runtime-foundation/run",
    ]) {
      expect(app.hasRoute({ method: "POST", url })).toBe(false);
      const result = await app.inject({ method: "POST", url, headers: { cookie: "aao_studio_sid=fake", "x-aao-studio-csrf": "hosted-demo-read-only" }, payload: {} });
      expect([404, 405]).toContain(result.statusCode);
    }
    expect(app.hasRoute({ method: "POST", url: "/api/v1/studio/workflows/:id/runs" })).toBe(false);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/studio/approvals/:id/resolve" })).toBe(false);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/studio/approvals/:id/edit-and-approve" })).toBe(false);
    expect((await app.inject("/api/v1/inspection/overview")).statusCode).toBe(404);
  });

  it("ignores remote approval settings: no listener, no page, no outbound webhook", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { AAO_REMOTE_APPROVAL_PUBLIC_URL: "https://approvals.example.test", AAO_REMOTE_APPROVAL_SECRET: "t".repeat(32), AAO_REMOTE_APPROVAL_WEBHOOK_SECRET: "w".repeat(32), AAO_REMOTE_APPROVAL_WEBHOOK_URL: "https://hooks.example.test" });
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (...args: unknown[]) => { calls.push(args); throw new Error("no network"); });
    const configured = await buildHostedDemoApp(process.cwd());
    try {
      expect((await configured.inject("/approve")).statusCode).toBe(404);
      expect((await configured.inject({ method: "POST", url: "/api/v1/remote/decision", payload: { token: "x" } })).statusCode).toBe(405);
      expect((await configured.inject("/api/v1/studio/runs")).body).not.toContain("approvals.example.test");
      expect(calls).toEqual([]);
    } finally {
      await configured.close();
      vi.unstubAllGlobals();
      process.env = saved;
    }
    const host = createStudioHost({ mode: "demo", inspectionSource: await createCanonicalDemoInspectionSource() });
    expect(() => registerStudioRoutes(Fastify(), { ...host, remote: {} as never }, createStudioSessionStore(), true)).toThrow(/inspection-only/);
  });

  it("allows entry from an external portfolio link but denies cross-origin API reads", async () => {
    expect((await app.inject({ url: "/", headers: { "sec-fetch-site": "cross-site" } })).statusCode).toBe(302);
    const denied = await app.inject({ url: "/api/v1/studio/session", headers: { host: "demo.example", origin: "https://other.example", "sec-fetch-site": "cross-site" } });
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await app.inject("/health/ready")).statusCode).toBe(200);
  });
});
