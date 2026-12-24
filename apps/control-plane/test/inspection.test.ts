import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { buildApp, createStudioHost, createStudioSessionStore } from "../src/app.js";

describe("control center inspection API", () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });
  const make = async () => {
    const inspectionSource = await createCanonicalDemoInspectionSource();
    app = buildApp({ inspectionSource, studio: createStudioHost({ mode: "demo", inspectionSource }), studioSessions: sessions = createStudioSessionStore() });
    return app;
  };
  let sessions = createStudioSessionStore();
  /** Studio reads need a session; legacy redirects and the inspection API in demo mode do not. */
  const studio = async (a: FastifyInstance, url: string) => {
    const login = await a.inject({ method: "POST", url: "/api/v1/studio/session", headers: { ...headers, "content-type": "application/json" }, payload: { token: sessions.bootstrapToken } });
    expect(login.statusCode).toBe(200);
    return a.inject({ method: "GET", url, headers: { ...headers, cookie: String(login.headers["set-cookie"]).split(";")[0]! } });
  };
  const headers = { host: "127.0.0.1:4000" };

  it("registers no inspection routes without a trusted source", async () => {
    app = buildApp();
    expect((await app.inject({ method: "GET", url: "/api/v1/inspection/overview" })).statusCode).toBe(404);
  });

  it("serves read-only projections", async () => {
    const a = await make();
    const overview = await a.inject({ method: "GET", url: "/api/v1/inspection/overview", headers });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().counts.companies).toBe(2);
    expect((await a.inject({ method: "GET", url: "/api/v1/inspection/runs/run.arbor.cr.incomplete", headers })).json().summary.status).toBe("UNKNOWN");
    expect((await a.inject({ method: "GET", url: "/api/v1/inspection/runs/run.northstar.cr.001/trace?limit=2", headers })).json().returnedEventCount).toBe(2);
    expect((await a.inject({ method: "GET", url: "/api/v1/inspection/approvals/approval.arbor.ops.002", headers })).json().approval.status).toBe("pending");
  });

  it("normalizes errors", async () => {
    const a = await make();
    const missing = await a.inject({ method: "GET", url: "/api/v1/inspection/runs/run.nope", headers });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("INSPECTION_NOT_FOUND");
    const tooMany = await a.inject({ method: "GET", url: "/api/v1/inspection/runs?limit=9999", headers });
    expect(tooMany.json().error.code).toBe("INSPECTION_LIMIT_EXCEEDED");
    expect((await a.inject({ method: "GET", url: "/api/v1/inspection/runs?x=1", headers })).statusCode).toBe(400);
  });

  it("refuses mutating methods and non-loopback hosts/origins; emits no CORS headers", async () => {
    const a = await make();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      expect((await a.inject({ method, url: "/api/v1/inspection/runs", headers })).statusCode).toBe(405);
    }
    expect((await a.inject({ method: "GET", url: "/api/v1/inspection/overview", headers: { host: "evil.example" } })).statusCode).toBe(403);
    expect((await a.inject({ method: "GET", url: "/api/v1/inspection/overview", headers: { ...headers, origin: "https://evil.example" } })).statusCode).toBe(403);
    const ok = await a.inject({ method: "GET", url: "/api/v1/inspection/overview", headers });
    expect(ok.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("redirects legacy Control Center URLs to the attested Studio origin with an inert response", async () => {
    const a = await make();
    for (const [url, location] of [
      ["/", "http://127.0.0.1:4000/studio"],
      ["/control-center", "http://127.0.0.1:4000/studio"],
      ["/control-center/runs/run.northstar.cr.001", "http://127.0.0.1:4000/studio#/runs/run.northstar.cr.001"],
      ["/control-center/companies/northstar-commerce/packs/aao.company-research@1.0.0", "http://127.0.0.1:4000/studio#/packs/aao.company-research%401.0.0/northstar-commerce"],
    ] as const) {
      const res = await a.inject({ method: "GET", url, headers });
      expect(res.statusCode, url).toBe(302);
      expect(res.headers.location).toBe(location);
      expect(res.headers["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.body).toBe("");
    }
    // The redirect target is process configuration, never the request's Host.
    expect((await a.inject({ method: "GET", url: "/", headers: { host: "localhost:9999" } })).headers.location).toBe("http://127.0.0.1:4000/studio");
  });

  it("serves no legacy page when Studio is not configured", async () => {
    app = buildApp({ inspectionSource: await createCanonicalDemoInspectionSource() });
    for (const url of ["/", "/control-center", "/control-center/runs/run.northstar.cr.001"]) {
      expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(404);
      expect((await app.inject({ method: "GET", url, headers: { host: "evil.example" } })).statusCode).toBe(403);
    }
  });

  it("keeps project-mode legacy URLs behind a Studio session", async () => {
    const inspectionSource = await createCanonicalDemoInspectionSource();
    app = buildApp({ inspectionSource, studio: { ...createStudioHost({ mode: "demo", inspectionSource }), protectInspection: true } });
    for (const url of ["/", "/control-center", "/control-center/runs/run.northstar.cr.001"]) {
      expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(401);
    }
  });

  it("labels demo provenance in Studio and serves Run detail with authoritative status and timeline", async () => {
    const a = await make();
    const res = await studio(a, "/api/v1/studio/runs/run.northstar.cr.001");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.evidenceKind).toBe("demonstration_fixture");
    expect(body.inspection.provenance.label).toContain("DEMO DATA");
    expect(body.summary).toMatchObject({ status: "COMPLETED", statusSource: "authoritative_runtime", companyId: "northstar-commerce" });
    expect(body.inspection.trace.events[0].sequence).toBe(0);
    expect(body.workflow.workflowId).toBe(body.summary.workflowId);
  });

  it("reports UNKNOWN for incomplete Runs in Studio", async () => {
    const a = await make();
    expect((await studio(a, "/api/v1/studio/runs/run.arbor.cr.incomplete")).json().summary).toMatchObject({ status: "UNKNOWN", statusSource: "unavailable" });
  });

  it("returns a safe 404 for unknown and 4xx for hostile legacy Run ids, with no stack trace", async () => {
    const a = await make();
    const res = await a.inject({ method: "GET", url: "/control-center/runs/run.missing.404", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("INSPECTION_NOT_FOUND");
    expect(res.body).toContain("was not found in known inspection sources");
    const hostile = await a.inject({ method: "GET", url: "/control-center/runs/%3Cscript%3Ealert(1)%3C%2Fscript%3E", headers });
    expect(hostile.statusCode).toBe(400);
    expect(hostile.headers["content-type"]).toContain("application/json");
    expect(hostile.headers.location).toBeUndefined();
    expect(hostile.body).not.toContain("script");
    for (const body of [res.body, hostile.body]) expect(body).not.toMatch(/\.ts:\d+|\.js:\d+|at\s+async\s+/);
  });

  it("refuses mutating methods and non-loopback hosts on browser run detail routes", async () => {
    const a = await make();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const res = await a.inject({
        method,
        url: "/control-center/runs/run.northstar.cr.001",
        headers,
      });
      expect(res.statusCode).toBe(405);
    }
    const evilHost = await a.inject({
      method: "GET",
      url: "/control-center/runs/run.northstar.cr.001",
      headers: { host: "evil.example" },
    });
    expect(evilHost.statusCode).toBe(403);

    const evilOrigin = await a.inject({
      method: "GET",
      url: "/control-center/runs/run.northstar.cr.001",
      headers: { ...headers, origin: "https://evil.example" },
    });
    expect(evilOrigin.statusCode).toBe(403);
  });

  it("keeps health endpoints working", async () => {
    const a = await make();
    expect((await a.inject({ method: "GET", url: "/health/live" })).statusCode).toBe(200);
  });

  it("serves integration diagnostics through the API and Studio", async () => {
    const a = await make();
    // JSON API
    const apiRes = await a.inject({
      method: "GET",
      url: "/api/v1/inspection/companies/northstar-commerce/packs/aao.company-research@1.0.0/diagnostics",
      headers,
    });
    expect(apiRes.statusCode).toBe(200);
    const json = apiRes.json();
    expect(json.status).toBe("NOT_VERIFIED");
    expect(json.requirements.length).toBeGreaterThan(0);
    expect(json.sourceProvenance.mode).toBe("demo");

    // Studio projects the same report.
    const ui = await studio(a, "/api/v1/studio/companies/northstar-commerce/packs/aao.company-research@1.0.0/readiness");
    expect(ui.statusCode).toBe(200);
    expect(ui.json().report).toEqual(json);
    expect(json.nextSteps.length).toBeGreaterThan(0);

    // 404 for unknown pack
    const notFoundRes = await a.inject({
      method: "GET",
      url: "/control-center/companies/northstar-commerce/packs/pack.unknown@1.0.0",
      headers,
    });
    expect(notFoundRes.statusCode).toBe(404);
  });

  it("serves advanced Run analysis through the API and Studio", async () => {
    const a = await make();
    // JSON API
    const analysisRes = await a.inject({
      method: "GET",
      url: "/api/v1/inspection/runs/run.northstar.cr.001/analysis",
      headers,
    });
    expect(analysisRes.statusCode).toBe(200);
    const json = analysisRes.json();
    expect(json.runId).toBe("run.northstar.cr.001");
    expect(json.authoritativeStatus).toBe("COMPLETED");
    expect(json.nodes.length).toBeGreaterThan(0);
    expect(json.attempts.length).toBeGreaterThan(0);

    // Studio carries the same analysis, with counters worded by the shared formatter.
    const ui = (await studio(a, "/api/v1/studio/runs/run.northstar.cr.001")).json();
    expect(ui.advanced).toEqual(json);
    expect(ui.advanced.nodes.map((node: { nodeId: string }) => node.nodeId)).toContain("plan");
    expect(ui.advanced.attempts.filter((item: { nodeId: string }) => item.nodeId === "plan").length).toBeGreaterThan(0);
    expect(ui.counters).toContainEqual({ label: "Node Attempts", value: String(json.counters.nodeAttempts) });
    expect(ui.counters.map((row: { label: string }) => row.label)).not.toContain("Total Attempts");
  });

  it("lists company evidence in Studio only to an authenticated session", async () => {
    const a = await make();
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/companies", headers })).statusCode).toBe(401);
    expect((await a.inject({ method: "GET", url: "/api/v1/studio/companies/northstar-commerce/packs/aao.company-research@1.0.0/readiness", headers })).statusCode).toBe(401);
    const body = (await studio(a, "/api/v1/studio/companies")).json();
    expect(body.companies).toHaveLength(2);
    expect(body.compatibility.length).toBeGreaterThan(0);
  });
});
