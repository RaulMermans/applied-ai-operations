import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { TenantDirectory } from "@aao/durability";
import { publicOperationError } from "../studio/operations.js";
import { requireJson, studioError } from "../studio/routes.js";
import { authenticateApiKey, type AuthenticatedKey } from "./api-keys.js";
import type { TenantRuntime } from "./tenants.js";

const StartRequest = z.object({ workflowId: z.string().min(1).max(256), input: z.record(z.string(), z.unknown()) }).strict();
const IDENTITY_FIELDS = ["tenantId", "tenant", "requesterId", "requester", "requestedBy", "actorId", "actor", "principal", "role", "roles"];

/**
 * The API for programs (ADR-052): start a Run, and read the Runs that the
 * same key started. A browser session does not work here, and a key works
 * nowhere else.
 */
export function registerRunsApi(app: FastifyInstance, tenants: ReadonlyMap<string, TenantRuntime>, directoryOf: (tenantId: string) => TenantDirectory | undefined): void {
  const withKey = (handle: (tenant: TenantRuntime, key: AuthenticatedKey, request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    const key = await authenticateApiKey(request.headers.authorization, directoryOf);
    const tenant = key && tenants.get(key.tenantId);
    if (!key || !tenant) return studioError(reply.header("www-authenticate", "Bearer"), 401, "AUTH_REQUIRED", "A valid API key is required.");
    void reply.header("cache-control", "no-store");
    return handle(tenant, key, request, reply);
  };
  /** A Run of someone else, or of another tenant, gets the same answer as one that does not exist. */
  const statusOf = async ({ scope: { backend } }: TenantRuntime, { principal }: AuthenticatedKey, runId: string) => {
    const run = await backend.store.getRun(runId);
    const job = (await backend.queue.latest([runId])).get(runId);
    if ((run?.requester ?? job?.requester)?.id !== principal.id) return undefined;
    const checkpoint = run && await backend.store.getLatestCheckpoint(runId);
    const status = checkpoint?.executionSnapshot.run.status ?? "QUEUED";
    const failureCode = checkpoint?.failure?.executorFailure?.code ?? checkpoint?.failure?.code ?? (job?.state === "parked" ? job.lastErrorCode : undefined) ?? null;
    return { runId, workflow: { id: job?.workflowId ?? checkpoint!.workflowId, version: job?.workflowVersion ?? checkpoint!.workflowVersion }, requesterId: principal.id, status, execution: job?.state ?? null, failureCode };
  };

  app.post("/api/v1/runs", withKey(async (tenant, key, request, reply) => {
    if (!requireJson(request, reply)) return reply;
    const { body } = request;
    if (body && typeof body === "object" && IDENTITY_FIELDS.some((name) => Object.hasOwn(body, name))) return studioError(reply, 403, "STUDIO_FORBIDDEN", "The key alone says who asks and for which tenant. Remove the identity fields.");
    const parsed = StartRequest.safeParse(body);
    const idempotencyKey = request.headers["idempotency-key"];
    if (!parsed.success || (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !/^[\x21-\x7e]{1,200}$/.test(idempotencyKey)))) return studioError(reply, 400, "STUDIO_INVALID_REQUEST", "Send a workflowId and an input object. An Idempotency-Key has 1 to 200 printable characters.");
    try {
      const started = await tenant.host.operations!.startRun({ principal: key.principal, authority: "execute" }, { workflowId: parsed.data.workflowId, values: parsed.data.input, ...(idempotencyKey ? { idempotencyKey } : {}) }) as { runId: string; status: string };
      return await reply.code(started.status === "REPEATED" ? 200 : 202).send(await statusOf(tenant, key, started.runId));
    } catch (error) {
      const { code, message } = publicOperationError(error);
      return code === "DURABILITY_CONFLICT" ? studioError(reply, 409, code, "This Idempotency-Key was already used for another request.") : studioError(reply, code === "STUDIO_FORBIDDEN" ? 403 : 400, code, message);
    }
  }));
  app.get("/api/v1/runs/:id", withKey(async (tenant, key, request, reply) =>
    (await statusOf(tenant, key, (request.params as { id: string }).id)) ?? studioError(reply, 404, "STUDIO_NOT_FOUND", "Unknown run.")));
}
