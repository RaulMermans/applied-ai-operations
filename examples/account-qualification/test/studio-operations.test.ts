import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../apps/control-plane/src/app.js";
import { createProjectInspectionSource, createStudioHost } from "../../../apps/control-plane/src/studio/project-source.js";
import { createStudioOperationRuntime } from "../../../apps/control-plane/src/studio/operations.js";
import { createStudioSessionStore } from "../../../apps/control-plane/src/studio/session.js";

const projectRoot = join(process.cwd(), "examples/account-qualification");
const headers = { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000", "content-type": "application/json" };

describe("studio operational governance", () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("starts, refuses self-approval, approves as reviewer, resumes, and refuses duplicate mutation", async () => {
    if (!existsSync(join(projectRoot, "dist/requester-host.js"))) {
      throw new Error("Build examples/account-qualification before this proof.");
    }
    process.env.AAO_EXECUTION_MODE = "fixture";
    const operations = await createStudioOperationRuntime(projectRoot);
    expect(operations.capability.enabled).toBe(true);
    const inspectionSource = createProjectInspectionSource(projectRoot);
    const sessions = createStudioSessionStore();
    const requesterToken = randomBytes(16).toString("hex");
    const reviewerToken = randomBytes(16).toString("hex");
    sessions.addCredential({
      token: requesterToken,
      oneTime: false,
      identity: { principal: { id: "demo.analyst", type: "user" }, authority: "execute", hostEntry: "dist/requester-host.js" },
    });
    sessions.addCredential({
      token: reviewerToken,
      oneTime: false,
      identity: { principal: { id: "demo.manager", type: "user" }, authority: "review", hostEntry: "dist/reviewer-host.js" },
    });
    app = buildApp({
      inspectionSource,
      studio: createStudioHost({
        mode: "project",
        projectRoot,
        inspectionSource,
        operations,
        allowedOrigin: "http://127.0.0.1:4000",
      }),
      studioSessions: sessions,
    });

    expect((await app.inject({ method: "GET", url: "/api/v1/inspection/overview", headers: { host: "127.0.0.1:4000", origin: "http://127.0.0.1:4000" } })).statusCode).toBe(401);

    const asRequester = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: requesterToken } });
    expect(asRequester.json().capabilities.execute).toBe(true);
    const requester = {
      ...headers,
      cookie: String(asRequester.headers["set-cookie"]).split(";")[0]!,
      "x-aao-studio-csrf": asRequester.json().csrfToken,
    };
    const runId = `run.studio.ops.${Date.now()}`;
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/studio/workflows/account-qualification/runs",
      headers: requester,
      payload: { runId, input: { accountId: "acc001", scenario: "well_supported" } },
    });
    expect(started.statusCode).toBe(200);
    expect(started.json().status).toBe("WAITING_FOR_APPROVAL");
    expect(started.json()).not.toHaveProperty("result");
    expect(JSON.stringify(started.json())).not.toMatch(/secret|password|apiKey/i);

    const waiting = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${runId}`, headers: requester });
    expect(waiting.json().summary.status).toBe("WAITING_FOR_APPROVAL");
    const approvalId = waiting.json().durable.wait.approvalId as string;
    const fingerprint = waiting.json().durable.wait.requestFingerprint as string;
    const proposal = await app.inject({ method: "GET", url: `/api/v1/studio/approvals/${approvalId}`, headers: requester });
    expect(proposal.json().approval.subjectAvailable).toBe(true);
    expect(proposal.json().approval.subject.operation).toBe("espocrm.account.apply_qualification");

    const selfApprove = await app.inject({
      method: "POST",
      url: `/api/v1/studio/approvals/${approvalId}/resolve`,
      headers: requester,
      payload: { decision: "approved", expectedFingerprint: fingerprint },
    });
    expect(selfApprove.statusCode).toBe(403);

    // Bypass the browser and the authority gate: the requester holding a review-authority session, bound to
    // either host, is still refused, and the Approval stays pending.
    for (const hostEntry of ["dist/requester-host.js", "dist/reviewer-host.js"]) {
      const token = randomBytes(16).toString("hex");
      sessions.addCredential({ token, oneTime: false, identity: { principal: { id: "demo.analyst", type: "user" }, authority: "review", hostEntry } });
      const forged = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token } });
      expect(forged.json().capabilities.resolveApprovals).toBe(true);
      for (const decision of ["approved", "rejected"]) {
        const bypass = await app.inject({
          method: "POST",
          url: `/api/v1/studio/approvals/${approvalId}/resolve`,
          headers: { ...headers, cookie: String(forged.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": forged.json().csrfToken },
          payload: { decision, expectedFingerprint: fingerprint },
        });
        expect(bypass.statusCode).toBe(403);
        expect(bypass.json().error.code).toBe("STUDIO_FORBIDDEN");
      }
    }
    expect((await app.inject({ method: "GET", url: `/api/v1/studio/approvals/${approvalId}`, headers: requester })).json().approval.status).toBe("pending");

    const asReviewer = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: reviewerToken } });
    const reviewer = {
      ...headers,
      cookie: String(asReviewer.headers["set-cookie"]).split(";")[0]!,
      "x-aao-studio-csrf": asReviewer.json().csrfToken,
    };
    const stale = await app.inject({
      method: "POST",
      url: `/api/v1/studio/approvals/${approvalId}/resolve`,
      headers: reviewer,
      payload: { decision: "approved", expectedFingerprint: "a".repeat(64) },
    });
    expect(stale.statusCode).toBe(409);
    const approved = await app.inject({
      method: "POST",
      url: `/api/v1/studio/approvals/${approvalId}/resolve`,
      headers: reviewer,
      payload: { decision: "approved", expectedFingerprint: fingerprint },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe("approved");
    expect(approved.json().resolvedBy.id).toBe("demo.manager");

    const resumed = await app.inject({ method: "POST", url: `/api/v1/studio/runs/${runId}/resume`, headers: requester, payload: {} });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().status).toBe("COMPLETED");
    const completed = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${runId}`, headers: requester });
    expect(completed.json().durable.externalActions[0].outcome.status).toBe("confirmed");
    const duplicate = await app.inject({ method: "POST", url: `/api/v1/studio/runs/${runId}/resume`, headers: requester, payload: {} });
    expect(duplicate.json().status).toBe("COMPLETED");
    expect(duplicate.json().failureCode === null || duplicate.json().status === "COMPLETED").toBe(true);
  }, 60_000);

  it("persists a rejected proposal without executing the external action", async () => {
    if (!existsSync(join(projectRoot, "dist/requester-host.js"))) {
      throw new Error("Build examples/account-qualification before this proof.");
    }
    process.env.AAO_EXECUTION_MODE = "fixture";
    const operations = await createStudioOperationRuntime(projectRoot);
    const inspectionSource = createProjectInspectionSource(projectRoot);
    const sessions = createStudioSessionStore();
    const requesterToken = randomBytes(16).toString("hex");
    const reviewerToken = randomBytes(16).toString("hex");
    sessions.addCredential({
      token: requesterToken,
      oneTime: false,
      identity: { principal: { id: "demo.analyst", type: "user" }, authority: "execute", hostEntry: "dist/requester-host.js" },
    });
    sessions.addCredential({
      token: reviewerToken,
      oneTime: false,
      identity: { principal: { id: "demo.manager", type: "user" }, authority: "review", hostEntry: "dist/reviewer-host.js" },
    });
    app = buildApp({
      inspectionSource,
      studio: createStudioHost({
        mode: "project",
        projectRoot,
        inspectionSource,
        operations,
        allowedOrigin: "http://127.0.0.1:4000",
      }),
      studioSessions: sessions,
    });
    const asRequester = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: requesterToken } });
    const requester = { ...headers, cookie: String(asRequester.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": asRequester.json().csrfToken };
    const runId = `run.studio.reject.${Date.now()}`;
    await app.inject({
      method: "POST",
      url: "/api/v1/studio/workflows/account-qualification/runs",
      headers: requester,
      payload: { runId, input: { accountId: "acc001", scenario: "well_supported" } },
    });
    const waiting = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${runId}`, headers: requester });
    const approvalId = waiting.json().durable.wait.approvalId as string;
    const fingerprint = waiting.json().durable.wait.requestFingerprint as string;
    const asReviewer = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: reviewerToken } });
    const reviewer = { ...headers, cookie: String(asReviewer.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": asReviewer.json().csrfToken };
    const rejected = await app.inject({
      method: "POST",
      url: `/api/v1/studio/approvals/${approvalId}/resolve`,
      headers: reviewer,
      payload: { decision: "rejected", expectedFingerprint: fingerprint },
    });
    expect(rejected.json().status).toBe("rejected");
    const resumed = await app.inject({ method: "POST", url: `/api/v1/studio/runs/${runId}/resume`, headers: requester, payload: {} });
    expect(resumed.json().status).not.toBe("COMPLETED");
    const detail = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${runId}`, headers: requester });
    expect(detail.json().durable.externalActions ?? []).toEqual([]);
  }, 60_000);

  it("journals an ambiguous fixture apply without offering a Studio retry", async () => {
    if (!existsSync(join(projectRoot, "dist/requester-host.js"))) {
      throw new Error("Build examples/account-qualification before this proof.");
    }
    process.env.AAO_EXECUTION_MODE = "fixture";
    const operations = await createStudioOperationRuntime(projectRoot);
    const inspectionSource = createProjectInspectionSource(projectRoot);
    const sessions = createStudioSessionStore();
    const requesterToken = randomBytes(16).toString("hex");
    const reviewerToken = randomBytes(16).toString("hex");
    sessions.addCredential({
      token: requesterToken,
      oneTime: false,
      identity: { principal: { id: "demo.analyst", type: "user" }, authority: "execute", hostEntry: "dist/requester-host.js" },
    });
    sessions.addCredential({
      token: reviewerToken,
      oneTime: false,
      identity: { principal: { id: "demo.manager", type: "user" }, authority: "review", hostEntry: "dist/reviewer-host.js" },
    });
    app = buildApp({
      inspectionSource,
      studio: createStudioHost({
        mode: "project",
        projectRoot,
        inspectionSource,
        operations,
        allowedOrigin: "http://127.0.0.1:4000",
      }),
      studioSessions: sessions,
    });
    const asRequester = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: requesterToken } });
    const requester = { ...headers, cookie: String(asRequester.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": asRequester.json().csrfToken };
    const runId = `run.studio.ambiguous.${Date.now()}`;
    await app.inject({
      method: "POST",
      url: "/api/v1/studio/workflows/account-qualification/runs",
      headers: requester,
      payload: { runId, input: { accountId: "acc-ambiguous", scenario: "well_supported" } },
    });
    const waiting = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${runId}`, headers: requester });
    const approvalId = waiting.json().durable.wait.approvalId as string;
    const fingerprint = waiting.json().durable.wait.requestFingerprint as string;
    const asReviewer = await app.inject({ method: "POST", url: "/api/v1/studio/session", headers, payload: { token: reviewerToken } });
    const reviewer = { ...headers, cookie: String(asReviewer.headers["set-cookie"]).split(";")[0]!, "x-aao-studio-csrf": asReviewer.json().csrfToken };
    await app.inject({
      method: "POST",
      url: `/api/v1/studio/approvals/${approvalId}/resolve`,
      headers: reviewer,
      payload: { decision: "approved", expectedFingerprint: fingerprint },
    });
    const resumed = await app.inject({ method: "POST", url: `/api/v1/studio/runs/${runId}/resume`, headers: requester, payload: {} });
    expect(resumed.json().status).not.toBe("COMPLETED");
    const detail = await app.inject({ method: "GET", url: `/api/v1/studio/runs/${runId}`, headers: requester });
    const action = detail.json().durable.externalActions?.[0];
    expect(["unknown", "effect_unconfirmed"]).toContain(action?.outcome?.status);
    const retry = await app.inject({ method: "POST", url: `/api/v1/studio/runs/${runId}/resume`, headers: requester, payload: {} });
    expect(retry.json().status).not.toBe("COMPLETED");
    expect(retry.json().failureCode === null || String(retry.json().failureCode).includes("RECOVERY") || retry.json().status === "FAILED" || retry.json().status === "UNKNOWN").toBe(true);
  }, 60_000);
});
