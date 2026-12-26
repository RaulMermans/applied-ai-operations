import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { OperatorInspectionError, executionCounterRows, formatTokenUsageText, normalizeInspectionError } from "@aao/operator-inspection";
import { ApprovalFieldValueSchema } from "@aao/contracts";
import { DurabilityError } from "@aao/durability";
import { StudioOverviewSchema, StudioProjectSchema, StudioSessionSchema } from "./contracts.js";
import { identityAs, parseCookie, type StudioAuthority, type StudioBoundIdentity, type StudioSessionRecord, type StudioSessionStore } from "./session.js";
import type { StudioHostContext } from "./project-source.js";
import { isExactStudioOrigin } from "./origin.js";
import { projectIntegrations, summarizeIntegrations } from "./hub.js";
import { describeStudioPack, studioPackRows } from "./packs.js";
import { inspectFoundationSuite, listRegisteredSuites, runRegisteredOfflineSuite } from "./evaluations.js";
import { publicOperationError } from "./operations.js";

const UNPROCESSABLE = new Set(["STUDIO_INVALID_EDIT", "APPROVAL_EDIT_NOT_ALLOWED", "APPROVAL_EDIT_INVALID", "APPROVAL_REASON_INVALID"]);
const EditAndApproveSchema = z.object({
  expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().max(1_000),
  changes: z.array(z.object({ path: z.string().max(256), value: ApprovalFieldValueSchema }).strict()).min(1).max(32),
}).strict();
const MUTATION_LIMIT = 64 * 1024;

function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  const normalized = normalizeInspectionError(err);
  return reply.code(normalized.httpStatus()).send(normalized.toResponse());
}

function queryString(request: FastifyRequest, key: string): string | undefined {
  const value = (request.query as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function studioError(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.header("cache-control", "no-store").code(status).send({ error: { code, message } });
}

function sessionPayload(host: StudioHostContext, session: StudioSessionRecord, boundHost: StudioGate["boundHost"]) {
  return StudioSessionSchema.parse({
    authenticated: true,
    identity: {
      id: session.identity.principal.id,
      type: "user",
      authority: session.identity.authority,
    },
    csrfToken: session.csrfToken,
    capabilities: {
      inspect: true,
      execute: identityAs(session, "execute") !== undefined && host.operations?.capability.enabled === true,
      resolveApprovals: identityAs(session, "review") !== undefined && host.operations?.capability.enabled === true,
    },
    boundHost,
    ...(session.member ? { member: { tenant: session.member.tenant, roles: session.member.roles, ...(session.member.displayName ? { displayName: session.member.displayName } : {}) } } : {}),
    expiresAt: new Date(session.expiresAt).toISOString(),
    dataClass: host.dataClass,
  });
}

/** Who a request is, and which Studio host it may use. The API below never decides that itself. */
export interface StudioGate {
  readonly boundHost: "loopback" | "hosted-demo" | "hosted-oidc";
  /** Answers with 401 or 403 and returns nothing if the request has no valid session. */
  authenticate(request: FastifyRequest, reply: FastifyReply): Promise<{ session: StudioSessionRecord; host: StudioHostContext } | undefined>;
}

function withOperations<T extends { operations?: unknown }>(host: StudioHostContext, project: T): T {
  const operations = host.operations?.describe() ?? { enabled: false, reason: "Operational runtime is not configured." };
  return { ...project, operations };
}

export const requireCsrf = (request: FastifyRequest, reply: FastifyReply, session: StudioSessionRecord) => {
  const header = request.headers["x-aao-studio-csrf"];
  if (typeof header !== "string" || header !== session.csrfToken) {
    studioError(reply, 403, "STUDIO_CSRF", "Mutation requests require the session CSRF token.");
    return false;
  }
  return true;
};

export const requireJson = (request: FastifyRequest, reply: FastifyReply) => {
  const type = request.headers["content-type"] ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    studioError(reply, 415, "STUDIO_UNSUPPORTED_MEDIA", "Mutations require application/json.");
    return false;
  }
  const length = Number(request.headers["content-length"] ?? 0);
  if (Number.isFinite(length) && length > MUTATION_LIMIT) {
    studioError(reply, 413, "STUDIO_PAYLOAD_TOO_LARGE", "Mutation body exceeds 64 KiB.");
    return false;
  }
  return true;
};

export function registerStudioRoutes(
  app: FastifyInstance,
  host: StudioHostContext,
  sessions: StudioSessionStore,
  hostedDemo = false,
): void {
  if (hostedDemo && (host.mode !== "demo" || host.dataClass !== "demonstration" || host.projectRoot !== undefined || host.operations !== undefined || host.remote !== undefined)) {
    throw new Error("Hosted Studio must use an inspection-only demonstration host.");
  }
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    const studio = path.startsWith("/api/v1/studio") || path === "/studio" || path.startsWith("/studio/");
    if (!studio) return;
    if (hostedDemo) {
      // Public fixture data has no browser credentials or mutation authority.
      // Cross-site navigation to Studio is allowed; cross-origin API reads are not.
      if (path.startsWith("/api/v1/studio")) {
        const site = request.headers["sec-fetch-site"];
        const origin = request.headers.origin;
        if (site === "cross-site" || site === "same-site" || (origin !== undefined && origin !== `https://${request.headers.host}` && origin !== `http://${request.headers.host}`)) {
          return studioError(reply, 403, "INSPECTION_INVALID_REQUEST", "Hosted Studio API is same-origin only.");
        }
      }
      return;
    }
    if (!isExactStudioOrigin(request, host.allowedOrigin)) {
      return studioError(reply, 403, "INSPECTION_INVALID_REQUEST", "Studio accepts the exact loopback origin of this process only.");
    }
  });

  const authenticate: StudioGate["authenticate"] = async (request, reply) => {
    if (hostedDemo) {
      // Stateless public viewer descriptor, not a credential. Never stored or accepted for writes.
      return { host, session: { id: "hosted-demo", expiresAt: Date.now() + 60 * 60 * 1000, csrfToken: "hosted-demo-read-only", identity: { principal: { id: "public.demo.viewer", type: "user" }, authority: "inspect" } } };
    }
    const sid = parseCookie(request.headers.cookie, sessions.cookieName());
    const session = sid ? sessions.get(sid) : undefined;
    if (!session) {
      studioError(reply, 401, "STUDIO_UNAUTHENTICATED", "Studio requires an operator session issued by this process.");
      return undefined;
    }
    return { session, host };
  };

  if (!hostedDemo) app.post("/api/v1/studio/session", async (request, reply) => {
    if (!requireJson(request, reply)) return;
    const body = request.body;
    const token = body && typeof body === "object" && "token" in body && typeof (body as { token: unknown }).token === "string"
      ? (body as { token: string }).token
      : "";
    const issued = sessions.issue(token);
    if (!issued) {
      return studioError(reply, 401, "STUDIO_UNAUTHENTICATED", "Operator token is invalid or has already been consumed.");
    }
    return reply
      .header("set-cookie", sessions.cookieHeader(issued.id))
      .header("cache-control", "no-store")
      .send(sessionPayload(host, issued, "loopback"));
  });

  if (!hostedDemo) app.post("/api/v1/studio/session/revoke", async (request, reply) => {
    const sid = parseCookie(request.headers.cookie, sessions.cookieName());
    if (sid) sessions.revoke(sid);
    return reply.header("set-cookie", sessions.cookieHeader("", true)).header("cache-control", "no-store").code(204).send();
  });

  registerStudioApi(app, { boundHost: hostedDemo ? "hosted-demo" : "loopback", authenticate });
}

/** The whole Studio API, the same for every way to sign in. Each handler gets the host of the request's own session. */
export function registerStudioApi(app: FastifyInstance, gate: StudioGate): void {
  const hostedDemo = gate.boundHost === "hosted-demo";
  const hosted = gate.boundHost === "hosted-oidc";
  app.get("/api/v1/studio/session", async (request, reply) => {
    const entry = await gate.authenticate(request, reply);
    if (!entry) return;
    return reply.header("cache-control", "no-store").send(sessionPayload(entry.host, entry.session, gate.boundHost));
  });

  const read = <T>(handler: (host: StudioHostContext, request: FastifyRequest) => Promise<T>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const entry = await gate.authenticate(request, reply);
      if (!entry) return;
      try {
        return reply.header("cache-control", "no-store").send(await handler(entry.host, request));
      } catch (err) {
        // The records may be perfectly valid, so this must not be reported as invalid evidence.
        if (err instanceof DurabilityError && err.code === "DURABILITY_IO_FAILED") return studioError(reply, 503, "STUDIO_STORE_UNAVAILABLE", "The store cannot be read right now. Try again in a moment.");
        return sendError(reply, err);
      }
    };

  const mutate = (authority: Exclude<StudioAuthority, "inspect">, handler: (host: StudioHostContext, request: FastifyRequest, identity: StudioBoundIdentity) => Promise<unknown>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const entry = await gate.authenticate(request, reply);
      if (!entry) return;
      const { host, session } = entry;
      if (!requireJson(request, reply)) return;
      if (!requireCsrf(request, reply, session)) return;
      const identity = identityAs(session, authority);
      if (!identity) {
        return studioError(reply, 403, "STUDIO_FORBIDDEN", "This session is not authorized for the requested mutation.");
      }
      if (!host.operations?.capability.enabled) {
        return studioError(reply, 403, "STUDIO_OPERATIONS_DISABLED", host.operations?.capability.reason ?? "Operational controls are disabled.");
      }
      try {
        return reply.header("cache-control", "no-store").send(await handler(host, request, identity));
      } catch (err) {
        const exposed = publicOperationError(err);
        const status = exposed.code === "STUDIO_NOT_FOUND" ? 404 : UNPROCESSABLE.has(exposed.code) ? 422 : exposed.code === "STUDIO_FORBIDDEN" || exposed.code.startsWith("APPROVAL_") ? 403 : exposed.code === "STUDIO_INVALID_REQUEST" || exposed.code === "STUDIO_STALE_PROPOSAL" || exposed.code === "STUDIO_SUBJECT_UNAVAILABLE" || exposed.code.startsWith("DURABILITY_RETRY_") || exposed.code === "DURABLE_RUN_ALREADY_EXISTS" ? 409 : 400;
        return studioError(reply, status, exposed.code, exposed.message);
      }
    };

  app.get("/api/v1/studio/project", read(async (host) => StudioProjectSchema.parse(withOperations(host, await host.studio.project()))));
  app.get("/api/v1/studio/overview", read(async (host) => {
    const overview = await host.studio.overview();
    return StudioOverviewSchema.parse({ ...overview, project: withOperations(host, overview.project) });
  }));
  app.get("/api/v1/studio/workflows", read(async (host) => ({ workflows: await host.studio.workflows() })));
  app.get("/api/v1/studio/workflows/:id", read(async (host, request) => {
    const id = (request.params as { id: string }).id;
    const workflow = await host.studio.workflow(id);
    if (!workflow) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", `Unknown workflow '${id}'.`);
    return { workflow };
  }));
  app.get("/api/v1/studio/runs", read(async (host, request) => ({
    runs: await host.studio.runs({
      search: queryString(request, "search"),
      status: queryString(request, "status"),
      workflowId: queryString(request, "workflowId"),
      sort: queryString(request, "sort") === "createdAt" ? "createdAt" : "updatedAt",
    }),
  })));
  app.get("/api/v1/studio/runs/:id", read(async (host, request) => {
    const id = (request.params as { id: string }).id;
    const detail = await host.studio.run(id);
    if (!detail) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", `Unknown run '${id}'.`);
    return {
      evidenceKind: detail.evidenceKind,
      summary: detail.summary,
      durable: detail.durable ?? null,
      inspection: detail.inspection ?? null,
      advanced: detail.advanced ?? null,
      // Rendered by the formatters the CLI uses, so Studio cannot word or count evidence differently.
      counters: detail.advanced ? executionCounterRows(detail.advanced).map(([label, value]) => ({ label, value })) : [],
      nodeTokenUsage: Object.fromEntries(
        (detail.advanced?.nodes ?? []).flatMap((node) => node.tokenUsage ? [[node.nodeId, formatTokenUsageText(node.tokenUsage)]] : []),
      ),
      operations: detail.operations ?? [],
      workflow: detail.workflow ?? null,
      workspace: detail.workspace ?? null,
      outbox: detail.outbox ?? [],
      execution: detail.execution ?? null,
    };
  }));
  app.get("/api/v1/studio/runs/:id/workspace", read(async (host, request) => {
    const detail = await host.studio.run((request.params as { id: string }).id);
    if (!detail) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", "Unknown run.");
    return { workspace: detail.workspace ?? null, outbox: detail.outbox ?? [] };
  }));
  app.get("/api/v1/studio/approvals", read(async (host) => ({ approvals: await host.studio.approvals() })));
  app.get("/api/v1/studio/approvals/:id", read(async (host, request) => {
    const detail = await host.studio.approval((request.params as { id: string }).id);
    if (!detail) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", "Unknown approval.");
    return { approval: detail };
  }));
  app.get("/api/v1/studio/integrations", read(async (host) => {
    const details = projectIntegrations(host.projectRoot, host.operations?.capability.enabled === true, host.environment);
    return { ...summarizeIntegrations(details), details };
  }));
  app.get("/api/v1/studio/integrations/:id", read(async (host, request) => {
    const id = (request.params as { id: string }).id;
    const details = projectIntegrations(host.projectRoot, host.operations?.capability.enabled === true, host.environment);
    const integration = details.find((item) => item.id === id);
    if (!integration) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", `Unknown integration '${id}'.`);
    return { integration };
  }));
  app.get("/api/v1/studio/packs", read(async (host, request) => {
    const query = queryString(request, "q");
    if (host.mode === "demo") {
      const listed = await host.inspection.listCapabilityPacks().catch(() => undefined);
      if (listed) {
        const packs = listed.packs.filter((pack) => {
          if (!query) return true;
          const hay = `${pack.id} ${pack.name} ${pack.description} ${pack.category}`.toLowerCase();
          return hay.includes(query.toLowerCase());
        });
        return {
          packs: packs.map((pack) => ({
            id: pack.id,
            identity: pack.identity,
            name: pack.name,
            version: pack.version,
            category: pack.category,
            description: pack.description,
            outcomeClass: pack.outcomeClass,
            compatibility: listed.compatibility.find((row) => row.packIdentity === pack.identity)?.verified ? "READY" : listed.compatibility.find((row) => row.packIdentity === pack.identity)?.status === "INCOMPATIBLE" ? "BLOCKED" : "NOT_VERIFIED",
            verified: listed.compatibility.find((row) => row.packIdentity === pack.identity)?.verified === true,
          })),
        };
      }
    }
    return { packs: studioPackRows(query) };
  }));
  app.get("/api/v1/studio/packs/:id", read(async (host, request) => {
    const id = decodeURIComponent((request.params as { id: string }).id);
    if (host.mode === "demo") {
      const listed = await host.inspection.listCapabilityPacks().catch(() => undefined);
      const pack = listed?.packs.find((item) => item.id === id || item.identity === id);
      const compat = listed?.compatibility.find((row) => row.packId === id || row.packIdentity === id || row.packIdentity.startsWith(id));
      if (pack) {
        const detail = describeStudioPack(pack.identity);
        if (detail) {
          return {
            pack: {
              ...detail,
              compatibility: {
                ...detail.compatibility,
                status: compat?.verified ? "READY" : compat?.status === "INCOMPATIBLE" ? "BLOCKED" : detail.compatibility.status,
                verified: compat?.verified === true,
                diagnostic: compat?.diagnostic ?? detail.compatibility.diagnostic,
              },
            },
          };
        }
      }
    }
    const pack = describeStudioPack(id);
    if (!pack) throw new OperatorInspectionError("INSPECTION_NOT_FOUND", `Unknown capability pack '${id}'.`);
    return { pack };
  }));
  app.get("/api/v1/studio/companies", read(async (host) => {
    try {
      const companies = await host.inspection.listCompanies();
      const { compatibility } = await host.inspection.listCapabilityPacks();
      return { companies, compatibility };
    } catch (err) {
      const normalized = normalizeInspectionError(err);
      if (normalized.code !== "INSPECTION_SOURCE_UNAVAILABLE") throw normalized;
      return { companies: [], compatibility: [], unavailableReason: normalized.message };
    }
  }));
  app.get("/api/v1/studio/companies/:companyId/packs/:packRef/readiness", read(async (host, request) => {
    const { companyId, packRef } = request.params as { companyId: string; packRef: string };
    return { report: await host.inspection.getIntegrationDiagnostics(companyId, packRef) };
  }));
  app.get("/api/v1/studio/evaluations", read(async (host) => listRegisteredSuites(host.evalRoot)));
  app.get("/api/v1/studio/evaluations/:id", read(async (host, request) => {
    const id = (request.params as { id: string }).id;
    if (id !== "runtime-foundation") throw new OperatorInspectionError("INSPECTION_NOT_FOUND", "Unknown evaluation suite.");
    const body = inspectFoundationSuite(host.evalRoot);
    if ("error" in body) throw new OperatorInspectionError("INSPECTION_SOURCE_UNAVAILABLE", body.error);
    return { suite: body };
  }));
  app.get("/api/v1/studio/settings", read(async (host) => {
    const project = withOperations(host, await host.studio.project());
    return {
      project: {
        id: project.projectId,
        name: project.name,
        frameworkVersion: project.frameworkVersion,
        readiness: project.readiness,
        executionMode: hostedDemo ? "demonstration" : (host.environment ?? process.env).AAO_EXECUTION_MODE === "live" ? "live" : host.mode === "demo" ? "demonstration" : "fixture",
        durabilityBackend: project.durabilityBackend,
        durabilityRoot: project.durabilityRoot,
      },
      operations: project.operations,
      liveProviderVerification: project.liveProviderVerification,
      evidenceSources: project.inspectionSources,
      permissionClasses: ["read_only", "write_draft", "external_side_effect"],
      governance: {
        selfApproval: "A requester cannot approve their own request unless the Workflow allows it.",
        studioAuthority: hostedDemo ? "Public read-only fixture inspection. No operator credentials or execution authority." : hosted ? "Roles come from the identity provider at each sign-in. The server checks them on every request." : "Host-attested viewer, requester, and reviewer sessions. Login does not grant mutation authority.",
      },
      limitations: [
        "Studio is optional and is not in the Framework SDK package.",
        ...(hosted ? [] : ["A local bootstrap token is not enterprise authentication."]),
        "Live providers remain unverified unless the host recorded live provider identity.",
        "Hash-chained Audit is not independently tamper-proof on a compromised host.",
      ],
    };
  }));
  app.get("/api/v1/studio/audit", read(async (host, request) => ({
    events: await host.studio.audit({
      runId: queryString(request, "runId"),
      type: queryString(request, "type"),
    }),
    source: host.operations?.durabilityRoot ? "configured" : host.mode === "demo" ? "unavailable" : "configured",
  })));

  // Hosted mode never registers any operational or evaluation mutation route.
  if (hostedDemo) return;

  app.post("/api/v1/studio/workflows/:id/runs", mutate("execute", async (host, request, identity) => {
    const workflowId = (request.params as { id: string }).id;
    const body = request.body as { input?: unknown; runId?: unknown };
    if (!body || typeof body !== "object" || body.input === undefined || typeof body.input !== "object" || Array.isArray(body.input)) {
      throw Object.assign(new Error("Provide a JSON object input."), { code: "STUDIO_INVALID_REQUEST" });
    }
    if (hosted && body.runId !== undefined) throw Object.assign(new Error("Hosted AAO creates the Run ID."), { code: "STUDIO_INVALID_REQUEST" });
    const started = await host.operations!.startRun(identity, {
      workflowId,
      values: body.input as Record<string, unknown>,
      ...(typeof body.runId === "string" ? { runId: body.runId } : {}),
    }) as { runId: string; status: string };
    if (started.status === "WAITING_FOR_APPROVAL") await host.remote?.sendForRun(started.runId);
    return started;
  }));
  app.post("/api/v1/studio/runs/:id/resume", mutate("execute", async (host, request, identity) => {
    const resumed = await host.operations!.resumeRun(identity, (request.params as { id: string }).id) as { runId: string; status: string };
    if (resumed.status === "WAITING_FOR_APPROVAL") await host.remote?.sendForRun(resumed.runId);
    return resumed;
  }));
  app.post("/api/v1/studio/runs/:id/retry-external", mutate("execute", async (host, request, identity) =>
    host.operations!.retryRun(identity, (request.params as { id: string }).id)));
  app.post("/api/v1/studio/runs/:id/cancel", mutate("execute", async (host, request, identity) =>
    host.operations!.cancelRun(identity, (request.params as { id: string }).id)));
  // Sends fresh links, for example after the first ones expired. The response never contains a link.
  app.post("/api/v1/studio/approvals/:id/request-remote", mutate("execute", async (host, request, identity) => {
    if (!host.remote) throw Object.assign(new Error("Remote approvals are not configured."), { code: "STUDIO_INVALID_REQUEST" });
    if (hosted) {
      const approval = await host.studio.approval((request.params as { id: string }).id);
      if (!approval) throw Object.assign(new Error("Unknown approval."), { code: "STUDIO_NOT_FOUND" });
      if (approval.requestedBy.id !== identity.principal.id) throw Object.assign(new Error("Only the requester of this Run can do that."), { code: "STUDIO_FORBIDDEN" });
    }
    const { status, attemptedAt, expiresAt } = await host.remote.send((request.params as { id: string }).id).catch((error: { code?: string; message: string }) => {
      throw Object.assign(new Error(error.message), { code: error.code === "REMOTE_APPROVAL_STALE" ? "STUDIO_STALE_PROPOSAL" : "STUDIO_INVALID_REQUEST" });
    });
    return { status, attemptedAt, expiresAt };
  }));
  app.post("/api/v1/studio/evaluations/:id/run", async (request, reply) => {
    const entry = await gate.authenticate(request, reply);
    if (!entry) return;
    const { host, session } = entry;
    if (!requireJson(request, reply)) return;
    if (!requireCsrf(request, reply, session)) return;
    if (hosted) return studioError(reply, 403, "STUDIO_FORBIDDEN", "Evaluations run in local Studio and in CI, not on a shared installation.");
    if (session.identity.authority !== "execute") {
      return studioError(reply, 403, "STUDIO_FORBIDDEN", "Running an evaluation requires the requester session. Evaluation still grants no execution authority.");
    }
    const id = (request.params as { id: string }).id;
    const result = await runRegisteredOfflineSuite(id, host.evalRoot);
    if ("error" in result) {
      const status = result.code === "STUDIO_INVALID_REQUEST" ? 409 : 400;
      return studioError(reply, status, result.code, result.error);
    }
    return reply.header("cache-control", "no-store").send({ suite: result });
  });
  // A corrected proposal has its own route, so an edit can never be mistaken for approval of the original.
  app.post("/api/v1/studio/approvals/:id/edit-and-approve", mutate("review", async (host, request, identity) => {
    const body = EditAndApproveSchema.safeParse(request.body);
    if (!body.success) {
      throw Object.assign(new Error("Send expectedFingerprint, a reason, and one or more changes with a field path and value."), { code: "STUDIO_INVALID_EDIT" });
    }
    return host.operations!.resolveApproval(identity, { approvalId: (request.params as { id: string }).id, decision: "approved", ...body.data });
  }));
  app.post("/api/v1/studio/approvals/:id/resolve", mutate("review", async (host, request, identity) => {
    const body = (request.body ?? {}) as { decision?: unknown; expectedFingerprint?: unknown; reason?: unknown };
    if ("changes" in body) {
      throw Object.assign(new Error("This route approves the original proposal only. Send edits to edit-and-approve."), { code: "STUDIO_INVALID_EDIT" });
    }
    if (body.reason !== undefined && typeof body.reason !== "string") {
      throw Object.assign(new Error("Reason must be text."), { code: "APPROVAL_REASON_INVALID" });
    }
    if (body.decision !== "approved" && body.decision !== "rejected") {
      throw Object.assign(new Error("Decision must be approved or rejected."), { code: "STUDIO_INVALID_REQUEST" });
    }
    if (typeof body.expectedFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedFingerprint)) {
      throw Object.assign(new Error("expectedFingerprint must be the current Approval fingerprint."), { code: "STUDIO_INVALID_REQUEST" });
    }
    return host.operations!.resolveApproval(identity, {
      approvalId: (request.params as { id: string }).id,
      decision: body.decision,
      expectedFingerprint: body.expectedFingerprint,
      ...(body.reason === undefined ? {} : { reason: body.reason }),
    });
  }));
}
