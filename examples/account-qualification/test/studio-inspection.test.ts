import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../apps/control-plane/src/app.js";
import { createProjectInspectionSource, createStudioHost } from "../../../apps/control-plane/src/studio/project-source.js";
import { createStudioSessionStore } from "../../../apps/control-plane/src/studio/session.js";
import { ANALYST, MANAGER, createQualificationApp } from "../src/host.js";
import { accountQualificationWorkflow } from "../src/workflow.js";

describe("studio project inspection against persisted qualification Runs", () => {
  const roots: string[] = [];
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
    while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  it("reflects a waiting Run and the later Approval without fabricating live verification", async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "aao-studio-qual-"));
    roots.push(stateRoot);
    const { app: runtime } = createQualificationApp({ principal: ANALYST, stateRoot, env: { AAO_EXECUTION_MODE: "fixture" } });
    const prepared = runtime.prepareWorkflow(accountQualificationWorkflow);
    await prepared.execute({
      runId: "run.studio.proof",
      initialState: { runId: "run.studio.proof", revision: 0, values: { request: { accountId: "acc001", scenario: "well_supported" } } },
    });

    const projectRoot = join(process.cwd(), "examples/account-qualification");
    const inspectionSource = createProjectInspectionSource(projectRoot, stateRoot);
    const sessions = createStudioSessionStore();
    app = buildApp({
      inspectionSource,
      studio: createStudioHost({ mode: "project", projectRoot, storeRoot: stateRoot, inspectionSource }),
      studioSessions: sessions,
    });
    const headers = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", "content-type": "application/json" };
    const login = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: sessions.bootstrapToken } });
    expect(login.json().identity.authority).toBe("inspect");
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const authed = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", cookie };

    const waiting = await app.inject({ method: "GET", url: "/api/v1/studio/runs", headers: authed });
    expect(waiting.json().runs[0].runId).toBe("run.studio.proof");
    expect(waiting.json().runs[0].status).toBe("WAITING_FOR_APPROVAL");
    const approvals = await app.inject({ method: "GET", url: "/api/v1/studio/approvals", headers: authed });
    expect(approvals.json().approvals[0].status).toBe("pending");
    expect((await app.inject({ method: "GET", url: "/api/v1/studio/project", headers: authed })).json().liveProviderVerification).toBe("NOT_VERIFIED");

    runtime.approvals.approve(runtime.approvals.list()[0]!.approvalId, MANAGER);
    const completed = await prepared.resume("run.studio.proof");
    expect(completed.execution?.run.status).toBe("COMPLETED");

    const refreshed = await app.inject({ method: "GET", url: "/api/v1/studio/runs/run.studio.proof", headers: authed });
    expect(refreshed.json().summary.status).toBe("COMPLETED");
    expect(refreshed.json().evidenceKind).toBe("persisted_local_record");
    expect(refreshed.json().durable.externalActions[0].outcome.status).toBe("confirmed");
  });
});
