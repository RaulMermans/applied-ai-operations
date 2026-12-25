import { defineTool, type GovernedExternalActionProposal, type JsonValue, type ToolDefinition } from "@aao/framework";
import { ESPOCRM_PROVIDER_CAPABILITIES } from "./capabilities.js";
import { ESPOCRM_LIMITS } from "./limits.js";
import type { EspoCrmFailureReason, EspoCrmProvider } from "./provider.js";

export const ESPOCRM_GET_ACCOUNT_TOOL_REF = Object.freeze({ id: "espocrm.account.get", version: "1.0.0" });
export const ESPOCRM_GET_EVIDENCE_TOOL_REF = Object.freeze({ id: "espocrm.account.qualification_evidence", version: "1.0.0" });
export const ESPOCRM_APPLY_QUALIFICATION_TOOL_REF = Object.freeze({ id: "espocrm.account.apply_qualification", version: "1.0.0" });

const ACCOUNT_PROPERTIES = {
  id: { type: "string" },
  name: { type: "string" },
  type: { type: "string" },
  industry: { type: "string" },
  website: { type: "string" },
  description: { type: "string" },
  versionNumber: { type: "number" },
} as const;

const ACCOUNT_SCHEMA = {
  type: "object",
  properties: ACCOUNT_PROPERTIES,
  required: ["id", "name", "type", "industry", "website", "description", "versionNumber"],
  additionalProperties: false,
};

const ID_INPUT = {
  type: "object",
  properties: { accountId: { type: "string", minLength: 1, maxLength: 256 } },
  required: ["accountId"],
  additionalProperties: false,
};

export const QUALIFICATION_PROPOSAL_SCHEMA = {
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
      properties: {
        accountId: { type: "string" },
        mode: { type: "string", enum: ["update", "abstain"] },
        expectedType: { type: "string" },
        newType: { type: "string" },
        expectedVersionNumber: { type: "number" },
      },
      required: ["accountId", "mode", "expectedType", "newType", "expectedVersionNumber"],
      additionalProperties: false,
    },
    providerPreconditions: {
      type: "object",
      properties: { expectedType: { type: "string" }, expectedVersionNumber: { type: "number" } },
      additionalProperties: false,
    },
    providerIdempotency: { type: "string", enum: ["none"] },
  },
  required: ["schemaVersion", "kind", "toolRef", "operation", "target", "arguments", "providerIdempotency"],
  additionalProperties: false,
};

const APPLY_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    accountId: { type: "string" },
    mode: { type: "string" },
    mutated: { type: "boolean" },
    reconciled: { type: "boolean" },
    verified: { type: "boolean" },
    beforeType: { type: "string" },
    afterType: { type: "string" },
    versionNumber: { type: "number" },
  },
  required: ["accountId", "mode", "mutated", "reconciled", "verified", "beforeType", "afterType", "versionNumber"],
  additionalProperties: false,
};

const FAILURE: Record<EspoCrmFailureReason, string> = {
  not_found: "NOT_FOUND",
  precondition_failed: "PRECONDITION_FAILED",
  rejected: "PROVIDER_REJECTED",
  rate_limited: "RATE_LIMITED",
  unavailable: "UNAVAILABLE",
  malformed: "MALFORMED_PROVIDER_RESPONSE",
  outcome_unknown: "EXTERNAL_OUTCOME_UNKNOWN",
  forbidden_dataset: "FORBIDDEN_DATASET",
};

/** The provider refused or was not reached before anything changed, and may accept the same write later. */
const transient = (reason: EspoCrmFailureReason): { retryable?: true } => (reason === "unavailable" || reason === "rate_limited" ? { retryable: true } : {});

export interface EspoCrmToolsOptions {
  provider: EspoCrmProvider;
}

export interface EspoCrmTools {
  getAccount: ToolDefinition;
  getEvidence: ToolDefinition;
  applyQualification: ToolDefinition;
}

export function createEspoCrmTools(options: EspoCrmToolsOptions): EspoCrmTools {
  const provider = options.provider;
  return {
    getAccount: defineTool({
      spec: {
        schemaVersion: 1,
        id: ESPOCRM_GET_ACCOUNT_TOOL_REF.id,
        version: ESPOCRM_GET_ACCOUNT_TOOL_REF.version,
        name: "Get EspoCRM account",
        inputSchema: ID_INPUT,
        outputSchema: { type: "object", properties: { account: ACCOUNT_SCHEMA }, required: ["account"], additionalProperties: false },
        permissionClasses: ["read_only"],
      },
      retrySafety: "safe",
      handler: {
        async execute({ input, signal }) {
          const accountId = (input as { accountId: string }).accountId;
          const result = await provider.getAccount(accountId, { signal });
          if (result.status === "failed") return { ok: false, code: FAILURE[result.reason] };
          return { ok: true, output: { account: result.value } as unknown as JsonValue };
        },
      },
    }),
    getEvidence: defineTool({
      spec: {
        schemaVersion: 1,
        id: ESPOCRM_GET_EVIDENCE_TOOL_REF.id,
        version: ESPOCRM_GET_EVIDENCE_TOOL_REF.version,
        name: "Get EspoCRM qualification evidence",
        inputSchema: ID_INPUT,
        outputSchema: {
          type: "object",
          properties: {
            account: ACCOUNT_SCHEMA,
            fields: { type: "object", additionalProperties: { type: "string" } },
            untrusted: { type: "boolean" },
          },
          required: ["account", "fields", "untrusted"],
          additionalProperties: false,
        },
        permissionClasses: ["read_only"],
      },
      retrySafety: "safe",
      handler: {
        async execute({ input, signal }) {
          const accountId = (input as { accountId: string }).accountId;
          const result = await provider.getQualificationEvidence(accountId, { signal });
          if (result.status === "failed") return { ok: false, code: FAILURE[result.reason] };
          return { ok: true, output: { account: result.value.account, fields: { ...result.value.fields }, untrusted: true } as unknown as JsonValue };
        },
      },
    }),
    applyQualification: defineTool({
      spec: {
        schemaVersion: 1,
        id: ESPOCRM_APPLY_QUALIFICATION_TOOL_REF.id,
        version: ESPOCRM_APPLY_QUALIFICATION_TOOL_REF.version,
        name: "Apply approved EspoCRM account qualification",
        inputSchema: QUALIFICATION_PROPOSAL_SCHEMA,
        outputSchema: APPLY_OUTPUT_SCHEMA,
        permissionClasses: ["external_side_effect"],
      },
      idempotency: "execution_id",
      external: {
        operation: "espocrm.account.apply_qualification",
        targetSystem: ESPOCRM_PROVIDER_CAPABILITIES.targetSystem,
        providerIdempotency: "none",
        // The connector writes only while the record has the version of the proposal.
        conditionalWrite: true,
      },
      handler: {
        async execute({ input, signal }) {
          const proposal = input as GovernedExternalActionProposal;
          const args = proposal.arguments as {
            accountId: string;
            mode: "update" | "abstain";
            expectedType: string;
            newType: string;
            expectedVersionNumber: number;
          };
          if (!(ESPOCRM_LIMITS.allowedQualificationTypes as readonly string[]).includes(args.newType) && args.mode === "update") {
            return { ok: false, code: "PROVIDER_REJECTED" };
          }
          const before = await provider.getAccount(args.accountId, { signal });
          if (before.status === "failed") {
            return { ok: false, code: FAILURE[before.reason], ...transient(before.reason) };
          }
          const result = await provider.applyQualification({
            accountId: args.accountId,
            expectedVersionNumber: args.expectedVersionNumber,
            expectedType: args.expectedType,
            newType: args.newType as (typeof ESPOCRM_LIMITS.allowedQualificationTypes)[number],
            mode: args.mode,
          }, { signal });
          if (result.status === "failed") {
            return { ok: false, code: FAILURE[result.reason], ...transient(result.reason) };
          }
          return {
            ok: true,
            output: {
              accountId: result.value.account.id,
              mode: args.mode,
              mutated: result.value.mutated,
              reconciled: result.value.reconciled,
              verified: true,
              beforeType: before.value.type,
              afterType: result.value.account.type,
              versionNumber: result.value.account.versionNumber,
            } as unknown as JsonValue,
          };
        },
        // Reads only. The version proves whether this exact write is still possible, landed, or was overtaken.
        async reconcile({ input, signal }) {
          const args = (input as GovernedExternalActionProposal).arguments as { accountId: string; mode: "update" | "abstain"; expectedType: string; newType: string; expectedVersionNumber: number };
          if (args.mode !== "update") return { status: "not_applied" };
          const current = await provider.getAccount(args.accountId, { signal });
          if (current.status === "failed") return { status: "indeterminate" };
          const { type, versionNumber } = current.value;
          if (type === args.expectedType && versionNumber === args.expectedVersionNumber) return { status: "not_applied" };
          if (type !== args.newType || versionNumber <= args.expectedVersionNumber) return { status: "indeterminate" };
          return { status: "applied", output: { accountId: current.value.id, mode: args.mode, mutated: true, reconciled: true, verified: true, beforeType: args.expectedType, afterType: type, versionNumber } as unknown as JsonValue };
        },
      },
    }),
  };
}
