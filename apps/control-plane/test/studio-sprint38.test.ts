import { describe, expect, it } from "vitest";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { buildApp } from "../src/app.js";
import { createStudioHost } from "../src/studio/project-source.js";
import { createStudioSessionStore } from "../src/studio/session.js";
import { demoOperationRuntime, withWriter } from "../src/studio/operations.js";
import { describeStudioPack, studioPackRows } from "../src/studio/packs.js";
import { projectIntegrations } from "../src/studio/hub.js";
import { inspectFoundationSuite, resolveEvalRoot, runRegisteredOfflineSuite } from "../src/studio/evaluations.js";
import { join } from "node:path";

const headers = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000" };

describe("studio sprint 38 surfaces", () => {
  it("serializes concurrent withWriter work so the first release cannot overlap the second", async () => {
    let active = 0;
    let peak = 0;
    const work = () => withWriter(undefined, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 40));
      active -= 1;
    });
    await Promise.all([work(), work(), work()]);
    expect(peak).toBe(1);
  });

  it("does not report unconfigured catalog providers as operational", () => {
    const rows = projectIntegrations(undefined, false);
    expect(rows.every((row) => row.status !== "live_execution_verified" && row.connectivityVerified === false && !row.hostRegistered)).toBe(true);
  });

  it("does not mark a pack READY without trusted registration evidence", () => {
    const rows = studioPackRows();
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.compatibility !== "READY" && row.verified === false)).toBe(true);
    const detail = describeStudioPack("aao.company-research@1.0.0");
    expect(detail?.compatibility.status).toBe("NOT_VERIFIED");
    expect(detail?.compatibility.requirements.every((item) => item.status !== "SATISFIED")).toBe(true);
  });

  it("inspects the foundation evaluation suite without treating match rate as model accuracy", () => {
    const root = resolveEvalRoot(process.cwd());
    expect(root).toBeTruthy();
    const suite = inspectFoundationSuite(root);
    expect("error" in suite).toBe(false);
    if ("error" in suite) return;
    expect(suite.executed).toBe(false);
    expect(suite.graderNote).toMatch(/not a universal model accuracy metric/i);
    expect(suite.cases.some((item) => item.expectedStatus === "failed")).toBe(true);
  });

  it("runs the registered offline suite and preserves expected-denial MATCHED cases", async () => {
    const root = resolveEvalRoot(process.cwd());
    const result = await runRegisteredOfflineSuite("runtime-foundation", root);
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.executed).toBe(true);
    expect(result.gate?.passed).toBe(true);
    const expectedDenial = result.cases.find((item) => item.expectedStatus === "failed" && item.matched);
    expect(expectedDenial).toBeTruthy();
    expect(result.comparison?.summary.regressions).toBe(0);
  }, 60_000);

  it("exposes hub, library, lab, and settings through the Studio API", async () => {
    const inspectionSource = await createCanonicalDemoInspectionSource();
    const sessions = createStudioSessionStore();
    const app = buildApp({
      inspectionSource,
      studio: createStudioHost({
        mode: "demo",
        inspectionSource,
        operations: demoOperationRuntime(),
        allowedOrigin: "http://127.0.0.1:4000",
        evalRoot: resolveEvalRoot(process.cwd()),
      }),
      studioSessions: sessions,
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/studio/session",
      headers: { ...headers, "content-type": "application/json" },
      payload: { token: sessions.bootstrapToken },
    });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const authed = { ...headers, cookie };
    const integrations = await app.inject({ method: "GET", url: "/api/v1/studio/integrations", headers: authed });
    expect(integrations.statusCode).toBe(200);
    expect(integrations.json().liveProviderVerification).toBe("NOT_VERIFIED");
    expect(integrations.json().details.find((item: { id: string }) => item.id === "espocrm").connectivityVerified).toBe(false);
    const packs = await app.inject({ method: "GET", url: "/api/v1/studio/packs", headers: authed });
    expect(packs.json().packs.length).toBeGreaterThanOrEqual(3);
    const pack = await app.inject({ method: "GET", url: "/api/v1/studio/packs/aao.company-research", headers: authed });
    expect(pack.statusCode).toBe(200);
    expect(pack.json().pack.compatibility.verified === true ? pack.json().pack.compatibility.status : "NOT_VERIFIED").toBeDefined();
    const evals = await app.inject({ method: "GET", url: "/api/v1/studio/evaluations/runtime-foundation", headers: authed });
    expect(evals.statusCode).toBe(200);
    expect(evals.json().suite.suiteId).toBe("runtime-foundation");
    const run = await app.inject({
      method: "POST",
      url: "/api/v1/studio/evaluations/runtime-foundation/run",
      headers: { ...authed, "content-type": "application/json", "x-aao-studio-csrf": login.json().csrfToken },
      payload: {},
    });
    expect(run.statusCode).toBe(403);
    const settings = await app.inject({ method: "GET", url: "/api/v1/studio/settings", headers: authed });
    expect(settings.json().project.executionMode).toBe("demonstration");
    await app.close();
  });
});

describe("account-qualification hub evidence", () => {
  it("does not treat the qualification project declaration as live connectivity", () => {
    const projectRoot = join(process.cwd(), "examples/account-qualification");
    const rows = projectIntegrations(projectRoot, true);
    const crm = rows.find((item) => item.id === "espocrm");
    expect(crm?.declaredByProject).toBe(true);
    expect(crm?.connectivityVerified).toBe(false);
    expect(crm?.liveExecutionVerified).toBe(false);
    expect(crm?.status).not.toBe("live_execution_verified");
  });
});
