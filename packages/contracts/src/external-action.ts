import { createHash } from "node:crypto";
import { z } from "zod";
import { JsonObjectSchema, ToolIdSchema, entityVersionSchema, identifierSchema, isoTimestampSchema, schemaVersionSchema, type JsonObject } from "./common.js";
import { PermissionClassesSchema, PrincipalSchema } from "./governance.js";
import { canonicalJsonStringify } from "./json.js";
import { isJsonSafe } from "./json-safety.js";

/**
 * Canonical governed external action (Sprint 34). Reuses Tool identity,
 * principals, and permission classes. Credentials never belong here.
 */
/** The target system names its records, not AAO, so any visible ASCII is allowed (ADR-054). */
const resourceIdSchema = z.string().regex(/^[!-~]{1,256}$/, "must be 1 to 256 visible ASCII characters without spaces");

export const ExternalTargetSchema = z
  .object({
    system: identifierSchema,
    resourceType: identifierSchema,
    resourceId: resourceIdSchema,
  })
  .strict();
export type ExternalTarget = z.infer<typeof ExternalTargetSchema>;

export const ProviderIdempotencySchema = z.enum(["supported", "none"]);
export type ProviderIdempotency = z.infer<typeof ProviderIdempotencySchema>;

export const GovernedExternalActionProposalSchema = z
  .object({
    schemaVersion: schemaVersionSchema(1),
    kind: z.literal("governed_external_action"),
    toolRef: z.object({ id: ToolIdSchema, version: entityVersionSchema }).strict(),
    operation: identifierSchema,
    target: ExternalTargetSchema,
    arguments: JsonObjectSchema,
    providerPreconditions: JsonObjectSchema.optional(),
    providerIdempotency: ProviderIdempotencySchema,
  })
  .strict();
export type GovernedExternalActionProposal = z.infer<typeof GovernedExternalActionProposalSchema>;

/** At most one day. A longer wait is not a pause any more. */
export const RetryAfterMsSchema = z.number().int().min(0).max(86_400_000);

export const ExternalExecutionOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("not_attempted") }).strict(),
  /** `retryAfterMs` is how long the provider asked to wait, counted from this answer. */
  z.object({ status: z.literal("provider_rejected"), reasonCode: identifierSchema, retryAfterMs: RetryAfterMsSchema.optional() }).strict(),
  z.object({ status: z.literal("confirmed"), verifiedAt: isoTimestampSchema, evidence: JsonObjectSchema }).strict(),
  z.object({ status: z.literal("unknown"), reasonCode: identifierSchema }).strict(),
  z.object({ status: z.literal("effect_unconfirmed"), reasonCode: identifierSchema }).strict(),
]);
export type ExternalExecutionOutcome = z.infer<typeof ExternalExecutionOutcomeSchema>;

export const ExternalActionIntentStatusSchema = z.enum(["recorded", "invoked", "completed", "unknown", "blocked"]);
export type ExternalActionIntentStatus = z.infer<typeof ExternalActionIntentStatusSchema>;

export const ExternalProviderInvocationStateSchema = z.enum(["not_called", "called", "reconciled"]);
export type ExternalProviderInvocationState = z.infer<typeof ExternalProviderInvocationStateSchema>;

export const ExternalRecoveryStatusSchema = z.enum(["not_needed", "reused_result", "reconciled", "unresolved"]);
export type ExternalRecoveryStatus = z.infer<typeof ExternalRecoveryStatusSchema>;

export const ExternalActionRecordSchema = z
  .object({
    schemaVersion: schemaVersionSchema(1),
    runId: identifierSchema,
    workflowId: identifierSchema,
    workflowVersion: entityVersionSchema,
    toolExecutionId: identifierSchema,
    proposal: GovernedExternalActionProposalSchema,
    requestingPrincipal: PrincipalSchema,
    requiredPermissionClasses: PermissionClassesSchema,
    approvalId: identifierSchema,
    approvalRequestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    operationIdentity: identifierSchema,
    intentStatus: ExternalActionIntentStatusSchema,
    providerInvocationState: ExternalProviderInvocationStateSchema,
    outcome: ExternalExecutionOutcomeSchema.optional(),
    recoveryStatus: ExternalRecoveryStatusSchema.optional(),
    failureReason: z.string().max(300).optional(),
  })
  .strict();
export type ExternalActionRecord = z.infer<typeof ExternalActionRecordSchema>;

const ACTION_DOMAIN = "aao.governed-external-action.v1";
const IDEMPOTENCY_DOMAIN = "aao.external-idempotency.v1";

/** SHA-256 of the exact proposed mutation. Changing tool, operation, target, arguments, or preconditions yields a new digest. */
export function fingerprintGovernedExternalAction(proposal: GovernedExternalActionProposal): string {
  return createHash("sha256").update(canonicalJsonStringify({ domain: ACTION_DOMAIN, proposal }), "utf8").digest("hex");
}

/**
 * Provider idempotency key scoped to the logical Tool execution, provider, and
 * target. Passed only when the Tool explicitly declares provider support.
 */
export function externalIdempotencyKey(material: { toolExecutionId: string; system: string; resourceType: string; resourceId: string }): string {
  return createHash("sha256")
    .update(canonicalJsonStringify({ domain: IDEMPOTENCY_DOMAIN, ...material }), "utf8")
    .digest("hex");
}

export function parseGovernedExternalActionProposal(value: unknown): GovernedExternalActionProposal | undefined {
  if (!isJsonSafe(value)) return undefined;
  const parsed = GovernedExternalActionProposalSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export type { JsonObject };
