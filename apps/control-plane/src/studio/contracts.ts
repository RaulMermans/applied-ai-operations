import { z } from "zod";
import {
  INSPECTION_LIMITS,
  OperatorSourceProvenanceSchema,
  SourceStatusSummarySchema,
} from "@aao/operator-inspection";

const bounded = z.string().min(1).max(INSPECTION_LIMITS.MAX_STRING_LENGTH);
const hex64 = z.string().regex(/^[a-f0-9]{64}$/);

export const StudioDataClassSchema = z.enum([
  "demonstration",
  "persisted_local",
  "live_provider_verified",
  "live_provider_not_verified",
]);
export type StudioDataClass = z.infer<typeof StudioDataClassSchema>;

export const StudioEvidenceKindSchema = z.enum([
  "demonstration_fixture",
  "persisted_local_record",
  "live_provider_unverified",
  "unavailable",
]);
export type StudioEvidenceKind = z.infer<typeof StudioEvidenceKindSchema>;

export const StudioProjectSchema = z
  .object({
    readOnly: z.boolean(),
    dataClass: StudioDataClassSchema,
    evidenceKind: StudioEvidenceKindSchema,
    name: bounded,
    projectId: bounded,
    frameworkVersion: z.string().max(64).nullable(),
    readiness: z.enum(["READY", "BLOCKED", "NOT_VERIFIED", "UNAVAILABLE"]),
    durabilityRoot: z.string().max(240).nullable(),
    durabilityBackend: z.string().min(1).max(32),
    registeredWorkflows: z.array(
      z
        .object({
          id: bounded,
          version: z.string().max(32),
          source: z.string().max(240),
          status: z.enum(["READY", "BLOCKED", "NOT_VERIFIED", "UNAVAILABLE"]),
          planFingerprint: hex64.optional(),
        })
        .strict(),
    ),
    inspectionSources: z.array(SourceStatusSummarySchema),
    provenance: OperatorSourceProvenanceSchema,
    liveProviderVerification: z.enum(["NOT_VERIFIED", "UNAVAILABLE", "READY"]),
    operations: z
      .object({
        enabled: z.boolean(),
        reason: bounded,
        requester: z.object({ id: bounded, hostEntry: bounded }).strict().optional(),
        reviewer: z.object({ id: bounded, hostEntry: bounded }).strict().optional(),
      })
      .strict(),
  })
  .strict();
export type StudioProject = z.infer<typeof StudioProjectSchema>;

export const StudioMetricSchema = z
  .object({
    id: bounded,
    label: bounded,
    value: z.number().int().nonnegative().nullable(),
    scope: bounded,
    unavailableReason: bounded.optional(),
  })
  .strict();
export type StudioMetric = z.infer<typeof StudioMetricSchema>;

/** What the job queue knows about a Run: who works on it, or why nobody does (ADR-051). */
export const StudioExecutionSchema = z
  .object({
    runId: bounded,
    workflowId: bounded,
    kind: z.enum(["start", "resume", "retry"]),
    state: z.enum(["queued", "leased", "lease_expired", "done", "parked"]),
    attempt: z.number().int().nonnegative(),
    retryCount: z.number().int().nonnegative(),
    leaseEpoch: z.number().int().nonnegative(),
    workerId: bounded.optional(),
    leaseExpiresAt: z.string().optional(),
    reclaimedFromWorkerId: bounded.optional(),
    availableAt: z.string(),
    lastErrorCode: bounded.optional(),
    updatedAt: z.string(),
  })
  .strict();
export type StudioExecution = z.infer<typeof StudioExecutionSchema>;

export const StudioOverviewSchema = z
  .object({
    project: StudioProjectSchema,
    metrics: z.array(StudioMetricSchema),
    recentRuns: z.array(z.unknown()),
    pendingApprovals: z.array(z.unknown()),
    unresolvedExternalActions: z.array(
      z
        .object({
          runId: bounded,
          toolExecutionId: bounded,
          operation: bounded,
          resourceId: bounded,
          outcomeStatus: z.string().max(64),
          recoveryStatus: z.string().max(64).optional(),
        })
        .strict(),
    ),
    execution: z.array(StudioExecutionSchema).optional(),
    emptyGuidance: bounded.optional(),
  })
  .strict();
export type StudioOverview = z.infer<typeof StudioOverviewSchema>;

export const StudioSessionSchema = z
  .object({
    authenticated: z.literal(true),
    identity: z
      .object({
        id: bounded,
        type: z.literal("user"),
        authority: z.enum(["inspect", "execute", "review"]),
      })
      .strict(),
    csrfToken: z.string().min(16).max(128),
    capabilities: z
      .object({
        inspect: z.literal(true),
        execute: z.boolean(),
        resolveApprovals: z.boolean(),
      })
      .strict(),
    boundHost: z.enum(["loopback", "hosted-demo", "hosted-oidc"]),
    /** Hosted sign-in only: the verified tenant and the roles from the identity provider. */
    member: z.object({
      tenant: z.object({ id: bounded, name: bounded }).strict(),
      roles: z.array(z.enum(["viewer", "requester", "reviewer", "admin"])).min(1),
      displayName: bounded.optional(),
    }).strict().optional(),
    expiresAt: z.string().min(1),
    dataClass: StudioDataClassSchema,
  })
  .strict();
export type StudioSession = z.infer<typeof StudioSessionSchema>;
