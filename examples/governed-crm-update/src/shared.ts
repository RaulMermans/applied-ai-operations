import { createAAO, createFileDurabilityStore, defineGovernance, defineTool, type GovernedExternalActionProposal, type Principal } from "@aao/framework";
import { join } from "node:path";

export const ANALYST: Principal = { id: "demo.analyst", type: "user" };
export const MANAGER: Principal = { id: "demo.manager", type: "user" };

export const TOOL_REF = { id: "crm.update_account_status", version: "1.0.0" } as const;
export const CRM_SYSTEM = "aao.reference.crm";

const governance = defineGovernance({
  actors: [ANALYST, MANAGER],
  roles: [
    { id: "analyst", version: "1.0.0", permissionClasses: ["read_only", "write_draft", "external_side_effect"] },
    { id: "manager", version: "1.0.0", permissionClasses: ["read_only"] },
  ],
  bindings: [
    { id: "analyst.binding", actorId: ANALYST.id, roleId: "analyst", status: "active" },
    { id: "manager.binding", actorId: MANAGER.id, roleId: "manager", status: "active" },
  ],
  policies: [],
});

const PROPOSAL_SCHEMA = {
  type: "object",
  properties: {
    schemaVersion: { type: "number", enum: [1] },
    kind: { type: "string", enum: ["governed_external_action"] },
    toolRef: {
      type: "object",
      properties: { id: { type: "string" }, version: { type: "string" } },
      required: ["id", "version"],
      additionalProperties: false,
    },
    operation: { type: "string" },
    target: {
      type: "object",
      properties: { system: { type: "string" }, resourceType: { type: "string" }, resourceId: { type: "string" } },
      required: ["system", "resourceType", "resourceId"],
      additionalProperties: false,
    },
    arguments: {
      type: "object",
      properties: { accountId: { type: "string" }, expectedStatus: { type: "string" }, newStatus: { type: "string" } },
      required: ["accountId", "expectedStatus", "newStatus"],
      additionalProperties: false,
    },
    providerPreconditions: {
      type: "object",
      properties: { expectedStatus: { type: "string" }, resourceVersion: { type: "number" } },
      additionalProperties: false,
    },
    providerIdempotency: { type: "string", enum: ["supported", "none"] },
  },
  required: ["schemaVersion", "kind", "toolRef", "operation", "target", "arguments", "providerIdempotency"],
  additionalProperties: false,
};

function crmUrl(): string {
  const url = process.env.AAO_REFERENCE_CRM_URL;
  if (!url) throw new Error("AAO_REFERENCE_CRM_URL is required");
  return url.replace(/\/$/, "");
}

async function crmFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${crmUrl()}${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
}

const updateAccount = defineTool({
  spec: {
    schemaVersion: 1,
    id: TOOL_REF.id,
    version: TOOL_REF.version,
    name: "Update reference CRM account status",
    inputSchema: PROPOSAL_SCHEMA,
    outputSchema: {
      type: "object",
      properties: {
        accountId: { type: "string" },
        status: { type: "string" },
        resourceVersion: { type: "number" },
        verified: { type: "boolean" },
        replayed: { type: "boolean" },
      },
      required: ["accountId", "status", "resourceVersion", "verified"],
      additionalProperties: false,
    },
    permissionClasses: ["external_side_effect"],
  },
  idempotency: "execution_id",
  external: { operation: "crm.update_account_status", targetSystem: CRM_SYSTEM, providerIdempotency: "supported" },
  handler: {
    async execute({ input, providerIdempotencyKey, signal }) {
      const proposal = input as GovernedExternalActionProposal;
      const args = proposal.arguments as { accountId: string; expectedStatus: string; newStatus: string };
      if (!providerIdempotencyKey) return { ok: false, code: "PROVIDER_IDEMPOTENCY_REQUIRED" };
      const existing = await crmFetch(`/operations/${providerIdempotencyKey}`, { signal });
      if (existing.ok) {
        const operation = await existing.json() as { committed?: boolean; newStatus?: string };
        if (operation.committed === true) {
          const account = await (await crmFetch(`/accounts/${args.accountId}`, { signal })).json() as { accountId: string; status: string; resourceVersion: number };
          return { ok: true, output: { accountId: account.accountId, status: account.status, resourceVersion: account.resourceVersion, verified: true, replayed: true } };
        }
        return { ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" };
      }
      let response: Response;
      try {
        response = await crmFetch(`/accounts/${args.accountId}`, {
          method: "PUT",
          signal,
          body: JSON.stringify({ expectedStatus: args.expectedStatus, newStatus: args.newStatus, idempotencyKey: providerIdempotencyKey }),
        });
      } catch {
        return { ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" };
      }
      if (response.status === 409) return { ok: false, code: "PRECONDITION_FAILED" };
      if (!response.ok) return { ok: false, code: "PROVIDER_REJECTED" };
      const body = await response.json() as { accountId: string; status: string; resourceVersion: number; replayed?: boolean };
      const verified = await crmFetch(`/accounts/${args.accountId}`, { signal });
      if (!verified.ok) return { ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" };
      const account = await verified.json() as { accountId: string; status: string; resourceVersion: number };
      if (account.status !== args.newStatus) return { ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" };
      return { ok: true, output: { accountId: account.accountId, status: account.status, resourceVersion: account.resourceVersion, verified: true, replayed: body.replayed === true } };
    },
  },
});

export function createGovernedCrmApp(principal: Principal) {
  return createAAO({
    governance,
    principalForRun: () => principal,
    tools: [updateAccount],
    durability: { store: createFileDurabilityStore({ root: join(process.cwd(), ".aao", "state") }) },
    externalExecution: { enabled: true, tools: [TOOL_REF] },
    deterministicExecutors: [{
      id: "crm.account.validate",
      version: "1.0.0",
      async execute({ state }) {
        const request = state.values.request as { accountId?: string; expectedStatus?: string; newStatus?: string } | undefined;
        if (!request?.accountId || !request.expectedStatus || !request.newStatus) return { ok: false, code: "INVALID_ACCOUNT_UPDATE" };
        const proposal: GovernedExternalActionProposal = {
          schemaVersion: 1,
          kind: "governed_external_action",
          toolRef: { id: TOOL_REF.id, version: TOOL_REF.version },
          operation: "crm.update_account_status",
          target: { system: CRM_SYSTEM, resourceType: "account", resourceId: request.accountId },
          arguments: { accountId: request.accountId, expectedStatus: request.expectedStatus, newStatus: request.newStatus },
          providerPreconditions: { expectedStatus: request.expectedStatus },
          providerIdempotency: "supported",
        };
        return { ok: true, statePatch: { proposal } };
      },
    }],
  });
}

export const registrations = [{ id: "crm-account-status", version: "1.0.0", source: "workflows/crm-account-status.yaml" }];
