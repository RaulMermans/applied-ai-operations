import { z } from "zod";
import { ApprovalIdSchema, JsonObjectSchema, NodeIdSchema, RunIdSchema, identifierSchema, isoTimestampSchema, schemaVersionSchema } from "./common.js";
import { PermissionClassesSchema, PrincipalSchema } from "./governance.js";

/** Canonical Approval states. Machine values only — no display strings here. */
export const ApprovalStatusSchema = z.enum(["pending", "approved", "rejected", "expired", "cancelled"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
const RESERVED_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/** Dotted path to one field inside the approval subject, e.g. `arguments.newType`. */
export const ApprovalFieldPathSchema = z
  .string()
  .max(256)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/)
  .refine((path) => path.split(".").every((segment) => !RESERVED_SEGMENTS.has(segment)));
const ScalarFieldValueSchema = z.union([z.string().max(4_000), z.number().finite(), z.boolean()]);
const ListItemSchema = z.string().min(1).max(200);
/** What a reviewer can put in a field: a scalar, or a list of strings. */
export const ApprovalFieldValueSchema = z.union([ScalarFieldValueSchema, z.array(ListItemSchema).max(64)]);
export type ApprovalFieldValue = z.infer<typeof ApprovalFieldValueSchema>;

const fieldBase = {
  path: ApprovalFieldPathSchema,
  when: z.object({ path: ApprovalFieldPathSchema, equals: ScalarFieldValueSchema }).strict().optional(),
  /** Where the subject itself keeps the value that the target system has now (ADR-054). Shown to the reviewer, never compared. */
  currentPath: ApprovalFieldPathSchema.optional(),
};
/** One value out of a closed set. It has no `type`, so policies from before Sprint 45 keep their fingerprint. */
const ChoiceFieldSchema = z.object({ ...fieldBase, allowedValues: z.array(ScalarFieldValueSchema).min(1).max(64) }).strict();
/** A set of strings, each out of a closed set. */
const StringListFieldSchema = z
  .object({ ...fieldBase, type: z.literal("string_list"), allowedValues: z.array(ListItemSchema).min(1).max(64), maxItems: z.number().int().min(1).max(64) })
  .strict();
/** Free text. `format` only says how to label it: AAO never renders it as markup. */
const TextFieldSchema = z
  .object({ ...fieldBase, type: z.literal("text"), format: z.enum(["plain", "markdown"]), maxLength: z.number().int().min(1).max(4_000) })
  .strict();

/**
 * The closed set of fields a reviewer may correct while approving (ADR-048).
 * It is static Workflow configuration, copied into the pending record. Any
 * field that is not listed is locked. `when` narrows a field to subjects
 * whose own value matches.
 */
export const ApprovalEditPolicySchema = z
  .object({
    editable: z
      .array(z.union([ChoiceFieldSchema, StringListFieldSchema, TextFieldSchema]))
      .min(1)
      .max(32)
      .refine((fields) => new Set(fields.map((field) => field.path)).size === fields.length),
  })
  .strict();
export type ApprovalEditPolicy = z.infer<typeof ApprovalEditPolicySchema>;

/**
 * How a decision reached AAO (ADR-049): the channel, and what was checked
 * there. Evidence recorded by the trusted host. It never grants authority.
 */
export const ApprovalProvenanceSchema = z
  .object({
    channel: identifierSchema.max(64),
    verification: z.object({ method: identifierSchema.max(64), evidenceId: identifierSchema.max(128), issuedAt: isoTimestampSchema, expiresAt: isoTimestampSchema }).strict().optional(),
  })
  .strict();
export type ApprovalProvenance = z.infer<typeof ApprovalProvenanceSchema>;

/**
 * Evidence of the human decision. `edit` exists only for an edited approval
 * and holds both payloads, so the exact change is provable from the record.
 */
export const ApprovalDecisionSchema = z
  .object({
    reason: z.string().trim().min(1).max(1_000).optional(),
    edit: z
      .object({
        /** State revision both fingerprints are bound to. */
        revision: z.number().int().nonnegative(),
        proposed: JsonObjectSchema,
        approved: JsonObjectSchema,
        approvedFingerprint: sha256Hex,
      })
      .strict()
      .optional(),
    provenance: ApprovalProvenanceSchema.optional(),
  })
  .strict();
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/**
 * Process-local approval evidence. The digest binds a request without copying
 * its proposed payload, except for an edited approval (see `decision`). Resolution evidence is never authentication input.
 */
export const ApprovalRecordSchema = z
  .object({
    schemaVersion: schemaVersionSchema(2),
    approvalId: ApprovalIdSchema,
    runId: RunIdSchema,
    nodeId: NodeIdSchema,
    requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    requestedBy: PrincipalSchema,
    requiredApproverRoleIds: z.array(identifierSchema).min(1).max(64).refine((ids) => new Set(ids).size === ids.length),
    allowSelfApproval: z.boolean(),
    status: ApprovalStatusSchema,
    requestedAt: isoTimestampSchema,
    resolvedAt: isoTimestampSchema.optional(),
    resolvedBy: PrincipalSchema.optional(),
    permissionClasses: PermissionClassesSchema,
    editPolicy: ApprovalEditPolicySchema.optional(),
    decision: ApprovalDecisionSchema.optional(),
  })
  .strict()
  .superRefine((record, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (record.status === "pending" && (record.resolvedAt !== undefined || record.resolvedBy !== undefined)) issue("status", "pending approval cannot have resolution evidence");
    if (record.status !== "pending" && record.resolvedAt === undefined) issue("resolvedAt", "terminal approval requires resolvedAt");
    if ((record.status === "approved" || record.status === "rejected") && record.resolvedBy?.type !== "user") issue("resolvedBy", "human decision requires a user resolver");
    if (record.decision !== undefined && record.status !== "approved" && record.status !== "rejected") issue("decision", "only a human decision carries decision evidence");
    if (record.decision?.edit !== undefined) {
      if (record.status !== "approved") issue("decision", "only an approval can carry an edit");
      if (record.editPolicy === undefined) issue("decision", "an edit requires an edit policy");
      if (record.decision.reason === undefined) issue("decision", "an edit requires a reason");
      if (record.decision.edit.approvedFingerprint === record.requestFingerprint) issue("decision", "an edit must change the subject");
    }
    if (record.resolvedAt !== undefined && Date.parse(record.resolvedAt) < Date.parse(record.requestedAt)) issue("resolvedAt", "resolution cannot predate request");
  });
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;
