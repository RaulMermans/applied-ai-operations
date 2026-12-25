import { randomUUID } from "node:crypto";
import { fingerprintApprovalSubject } from "@aao/approval";
import { createFileDurabilityStore } from "@aao/durability";
import { inspectProject, projectFile } from "@aao/framework/project";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import type { ApprovalProvenance, JsonValue, Principal } from "@aao/contracts";
import { FRAMEWORK_PIN } from "./pin.js";
import { releaseLocalWriterLock } from "./lock-release.js";
import { loadTrustedHost, readWorkflowSource, type TrustedHost } from "./trusted-host.js";
import type { StudioBoundIdentity } from "./session.js";

export interface OperationalCapability {
  readonly enabled: boolean;
  readonly reason: string;
  readonly requester?: { id: string; hostEntry: string };
  readonly reviewer?: { id: string; hostEntry: string };
}

export interface StudioOperationRuntime {
  readonly capability: OperationalCapability;
  readonly durabilityRoot?: string;
  describe(): OperationalCapability;
  startRun(identity: StudioBoundIdentity, input: { workflowId: string; runId?: string; values: Record<string, unknown> }): Promise<unknown>;
  resumeRun(identity: StudioBoundIdentity, runId: string): Promise<unknown>;
  /** Retries the failed external write of a FAILED Run under its existing Approval (ADR-049). */
  retryRun(identity: StudioBoundIdentity, runId: string): Promise<unknown>;
  cancelRun(identity: StudioBoundIdentity, runId: string): Promise<unknown>;
  resolveApproval(identity: StudioBoundIdentity, input: { approvalId: string; decision: "approved" | "rejected"; expectedFingerprint: string; reason?: string; changes?: readonly { path: string; value: string | number | boolean }[] }, provenance?: ApprovalProvenance): Promise<unknown>;
}

function durabilityAbsolute(projectRoot: string): string | undefined {
  const inspected = inspectProject(projectRoot, FRAMEWORK_PIN);
  const relative = inspected.manifest?.durability?.store.root;
  if (!relative) return undefined;
  try {
    return projectFile(projectRoot, relative);
  } catch {
    return undefined;
  }
}

function executionResult(runId: string, workflowId: string, version: string, planFingerprint: string, result: { ok: boolean; execution?: { run: { status: string } }; output?: unknown; failure?: { code: string; message?: string; details?: { durabilityCode?: string }; executorFailure?: { code: string } } }) {
  const status = result.execution?.run.status ?? "UNKNOWN";
  const failureCode = result.ok
    ? null
    : (typeof result.failure?.details?.durabilityCode === "string"
      ? result.failure.details.durabilityCode
      : result.failure?.executorFailure?.code ?? result.failure?.code ?? null);
  return {
    runId,
    workflow: { id: workflowId, version },
    planFingerprint,
    status,
    failureCode,
  };
}

/**
 * In-process exclusive mutation queue. The filesystem writer lock is
 * re-entrant for the same PID, so two overlapping Studio requests in this
 * process can otherwise claim the lock, finish independently, and let the
 * first `finally` release ownership while the second is still writing.
 * Cross-process exclusion remains the durability directory lock.
 */
let mutationTail: Promise<unknown> = Promise.resolve();

export async function withWriter<T>(storeRoot: string | undefined | (() => string | undefined), work: () => Promise<T>): Promise<T> {
  const run = async () => {
    try {
      return await work();
    } finally {
      const root = typeof storeRoot === "function" ? storeRoot() : storeRoot;
      if (root) releaseLocalWriterLock(root);
    }
  };
  const next = mutationTail.then(run, run);
  mutationTail = next.then(() => undefined, () => undefined);
  return next;
}

const EDIT_REFUSALS: Record<string, string> = {
  APPROVAL_EDIT_NOT_ALLOWED: "That field is locked for this proposal. The Approval is still pending.",
  APPROVAL_EDIT_INVALID: "The edit is not valid: use an allowed value that differs from the proposal, and give a reason. The Approval is still pending.",
  APPROVAL_REASON_INVALID: "The reason must be 1 to 1000 characters. The Approval is still pending.",
};

const RETRY_REFUSALS: Record<string, string> = {
  DURABILITY_RETRY_NOT_ALLOWED: "This Run did not fail at an external write that can be retried. Nothing was sent.",
  DURABILITY_RETRY_APPROVAL_INVALID: "The Approval behind this write is no longer valid. Nothing was sent.",
  DURABILITY_RETRY_TARGET_CHANGED: "The record changed after the proposal was made. Start a new Run. Nothing was sent.",
  DURABILITY_RETRY_OUTCOME_UNKNOWN: "AAO could not prove whether the earlier write took effect. Check the record in the target system. Nothing was sent.",
  DURABILITY_RETRY_EXHAUSTED: "This write reached the retry limit. Start a new Run. Nothing was sent.",
};

export function publicOperationError(err: unknown): { code: string; message: string } {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: string }).code) : "STUDIO_OPERATION_FAILED";
  const raw = err instanceof Error ? err.message : "Operation failed.";
  const known = code.startsWith("STUDIO_") || code.startsWith("APPROVAL_") || code.startsWith("DURABILITY_") || code.startsWith("FRAMEWORK_") || code.startsWith("TOOL_EXTERNAL_");
  if (known && raw.length <= 240 && !/api[_-]?key|password|secret|authorization|token=/i.test(raw)) {
    return { code, message: raw };
  }
  return { code, message: "The trusted host refused this operation. Inspect the durable Run, Approval, or Audit record for authorized operational detail." };
}

export async function createStudioOperationRuntime(projectRoot: string): Promise<StudioOperationRuntime> {
  process.env.AAO_PROJECT_ROOT = projectRoot;
  const inspected = inspectProject(projectRoot, FRAMEWORK_PIN);
  const manifest = inspected.manifest;
  // Looked up per use: the first Run creates the store, so it may not exist when Studio starts.
  const storeRoot = () => durabilityAbsolute(projectRoot);
  if (!manifest) {
    return disabled("Project manifest is unreadable. Operational controls stay disabled.");
  }
  let requester: TrustedHost | undefined;
  let reviewer: TrustedHost | undefined;
  try {
    requester = await loadTrustedHost(projectRoot, manifest.host.entry);
  } catch {
    return disabled("Trusted requester host could not be loaded. Operational controls stay disabled until host.entry is a compiled createProjectHost module.");
  }
  if (manifest.host.reviewEntry) {
    try {
      reviewer = await loadTrustedHost(projectRoot, manifest.host.reviewEntry);
    } catch {
      reviewer = undefined;
    }
  }
  if (!requester.attestedPrincipal || requester.attestedPrincipal.type !== "user") {
    return disabled("Trusted requester host did not attest a user principal.");
  }
  const capability: OperationalCapability = {
    enabled: true,
    reason: "Mutations delegate to the project-selected trusted host and the canonical Framework API.",
    requester: { id: requester.attestedPrincipal.id, hostEntry: manifest.host.entry },
    ...(reviewer?.attestedPrincipal
      ? { reviewer: { id: reviewer.attestedPrincipal.id, hostEntry: manifest.host.reviewEntry! } }
      : {}),
  };

  const hostFor = (identity: StudioBoundIdentity): TrustedHost => {
    if (identity.authority === "execute" && identity.hostEntry === manifest.host.entry) return requester!;
    if (identity.authority === "review" && reviewer && identity.hostEntry === manifest.host.reviewEntry) return reviewer;
    throw Object.assign(new Error("This session is not bound to a trusted operational host."), { code: "STUDIO_FORBIDDEN" });
  };

  const requirePrincipal = (identity: StudioBoundIdentity, host: TrustedHost): Principal => {
    if (!host.attestedPrincipal) throw Object.assign(new Error("Trusted host has no attested principal."), { code: "STUDIO_FORBIDDEN" });
    if (host.attestedPrincipal.id !== identity.principal.id || host.attestedPrincipal.type !== identity.principal.type) {
      throw Object.assign(new Error("Session identity does not match the host-attested principal."), { code: "STUDIO_FORBIDDEN" });
    }
    return host.attestedPrincipal;
  };

  const prepareRegistered = async (host: TrustedHost, runId: string) => {
    const view = await host.app.runs.inspect(runId);
    if (!view) throw Object.assign(new Error("Unknown run."), { code: "STUDIO_NOT_FOUND" });
    const item = manifest.workflows.find((entry) => entry.id === view.workflowId && entry.version === view.workflowVersion);
    if (!item) throw Object.assign(new Error("Resume requires the original registered workflow identity."), { code: "STUDIO_INVALID_REQUEST" });
    const source = readWorkflowSource(projectRoot, item.source);
    const compiled = compileWorkflowSource(source.text, source.format);
    if (!compiled.ok) throw Object.assign(new Error("Registered workflow failed canonical compilation."), { code: "STUDIO_INVALID_REQUEST" });
    return { item, workflow: compiled.plan.workflow };
  };
  const resumeWith = async (runId: string, trigger: "manual" | "approval" | "retry") => {
    const { item, workflow } = await prepareRegistered(requester!, runId);
    return withWriter(storeRoot, async () => {
      const prepared = requester!.app.prepareWorkflow(workflow);
      return executionResult(runId, item.id, item.version, prepared.planFingerprint, await prepared.resume(runId, { trigger }));
    });
  };
  /**
   * Continues a Run whose Approval Node allows it (ADR-049). The decision is
   * already durable, so nothing that happens here can undo it or fail it.
   * The Run continues on the requester's host, never on the reviewer's.
   */
  const continueAfterApproval = async (runId: string, nodeId: string): Promise<{ status: string; failureCode: string | null } | undefined> => {
    try {
      const { workflow } = await prepareRegistered(requester!, runId);
      const node = workflow.nodes.find((candidate) => candidate.id === nodeId);
      if ((node?.config as { autoResumeOnApproval?: unknown } | undefined)?.autoResumeOnApproval !== true) return undefined;
      const { status, failureCode } = await resumeWith(runId, "approval");
      return { status, failureCode };
    } catch (error) {
      return { status: "UNKNOWN", failureCode: publicOperationError(error).code };
    }
  };

  return {
    capability,
    get durabilityRoot() { return storeRoot(); },
    describe: () => capability,
    async startRun(identity, input) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Inspection sessions cannot start Workflows."), { code: "STUDIO_FORBIDDEN" });
      const host = hostFor(identity);
      requirePrincipal(identity, host);
      const matches = manifest.workflows.filter((item) => item.id === input.workflowId);
      if (matches.length !== 1) throw Object.assign(new Error("Select one registered workflow."), { code: "STUDIO_INVALID_REQUEST" });
      const item = matches[0]!;
      const source = readWorkflowSource(projectRoot, item.source);
      const compiled = compileWorkflowSource(source.text, source.format);
      if (!compiled.ok) throw Object.assign(new Error("Registered workflow failed canonical compilation."), { code: "STUDIO_INVALID_REQUEST" });
      if (input.values === null || typeof input.values !== "object" || Array.isArray(input.values)) {
        throw Object.assign(new Error("Workflow input must be a JSON object."), { code: "STUDIO_INVALID_REQUEST" });
      }
      return withWriter(storeRoot, async () => {
        const prepared = host.app.prepareWorkflow(compiled.plan.workflow);
        const runId = input.runId ?? randomUUID();
        const result = await prepared.execute({
          runId,
          initialState: { runId, revision: 0, values: { request: input.values as never } },
        });
        return executionResult(runId, item.id, item.version, prepared.planFingerprint, result);
      });
    },
    async resumeRun(identity, runId) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Resume requires the original requester host identity."), { code: "STUDIO_FORBIDDEN" });
      requirePrincipal(identity, hostFor(identity));
      return resumeWith(runId, "manual");
    },
    async retryRun(identity, runId) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Retry requires the original requester host identity."), { code: "STUDIO_FORBIDDEN" });
      requirePrincipal(identity, hostFor(identity));
      const result = await resumeWith(runId, "retry");
      if (result.failureCode?.startsWith("DURABILITY_RETRY_")) {
        throw Object.assign(new Error(RETRY_REFUSALS[result.failureCode] ?? "This write cannot be retried. Nothing was sent."), { code: result.failureCode });
      }
      return result;
    },
    async cancelRun(identity, runId) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Cancellation requires the requester host identity."), { code: "STUDIO_FORBIDDEN" });
      const host = hostFor(identity);
      requirePrincipal(identity, host);
      return withWriter(storeRoot, async () => {
        const result = await host.app.cancel(runId);
        if (!result.ok) throw Object.assign(new Error(result.failure.message), { code: result.failure.code });
        return { runId, cancelled: true };
      });
    },
    // The one decision path. Studio and remote links both use it; `provenance` only records which one did.
    async resolveApproval(identity, input, provenance = { channel: "studio" }) {
      if (identity.authority !== "review") throw Object.assign(new Error("Approval resolution requires the reviewer host identity."), { code: "STUDIO_FORBIDDEN" });
      const host = reviewer ? hostFor(identity) : undefined;
      if (!host) throw Object.assign(new Error("This project has no trusted reviewer host."), { code: "STUDIO_FORBIDDEN" });
      const principal = requirePrincipal(identity, host);
      const decided = await withWriter(storeRoot, async () => {
      const current = host.app.approvals.get(input.approvalId);
      if (!current) throw Object.assign(new Error("Unknown approval."), { code: "STUDIO_NOT_FOUND" });
      if (current.requestFingerprint !== input.expectedFingerprint) {
        throw Object.assign(new Error("The reviewed fingerprint does not match the current Approval record."), { code: "STUDIO_STALE_PROPOSAL" });
      }
      let reviewed: { revision: number; subject: JsonValue } | undefined;
      const root = storeRoot();
      if (root) {
        const store = createFileDurabilityStore({ root, access: "readonly" });
        const checkpoint = await store.getLatestCheckpoint(current.runId);
        const item = manifest.workflows.find((entry) => entry.id === checkpoint?.workflowId);
        if (checkpoint && item) {
          const source = readWorkflowSource(projectRoot, item.source);
          const compiled = compileWorkflowSource(source.text, source.format);
          const node = compiled.ok ? compiled.plan.workflow.nodes.find((candidate) => candidate.id === current.nodeId) : undefined;
          const key = node && node.kind === "approval" && node.config && typeof node.config === "object" && "subjectStateKey" in node.config
            ? String((node.config as { subjectStateKey: string }).subjectStateKey)
            : undefined;
          const subject = key ? checkpoint.executionSnapshot.stateSnapshot.values[key] : undefined;
          if (subject === undefined || !verifyApprovalFingerprint(current.runId, current.nodeId, checkpoint.executionSnapshot.stateSnapshot.revision, subject, current.requestFingerprint)) {
            throw Object.assign(new Error("Exact Approval subject is not available or no longer matches the fingerprint."), { code: "STUDIO_SUBJECT_UNAVAILABLE" });
          }
          reviewed = { revision: checkpoint.executionSnapshot.stateSnapshot.revision, subject };
        }
      }
      const authoritative = host.app.approvals.get(input.approvalId);
      if (!authoritative || authoritative.requestFingerprint !== input.expectedFingerprint || authoritative.status !== "pending") {
        throw Object.assign(new Error("The Approval changed before resolution."), { code: "STUDIO_STALE_PROPOSAL" });
      }
      if (input.changes && (input.decision !== "approved" || !reviewed)) {
        throw Object.assign(new Error("An edit needs the exact Approval subject and an approval decision."), { code: "STUDIO_SUBJECT_UNAVAILABLE" });
      }
      const options = { provenance, ...(input.reason === undefined ? {} : { reason: input.reason }) };
      try {
        const record = input.changes
          ? host.app.approvals.approveWithEdits(input.approvalId, principal, { revision: reviewed!.revision, proposed: reviewed!.subject, changes: input.changes, reason: input.reason ?? "", provenance })
          : input.decision === "approved"
            ? host.app.approvals.approve(input.approvalId, principal, options)
            : host.app.approvals.reject(input.approvalId, principal, options);
        return {
          nodeId: record.nodeId,
          runId: record.runId,
          approvalId: record.approvalId,
          status: record.status,
          requestFingerprint: record.requestFingerprint,
          resolvedBy: record.resolvedBy,
          resolvedAt: record.resolvedAt,
        };
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String((error as { code: string }).code) : "APPROVAL_RESOLUTION_FAILED";
        throw Object.assign(new Error(EDIT_REFUSALS[code] ?? "Approval decision was refused by canonical Governance."), { code });
      }
      });
      const { nodeId, ...result } = decided;
      const resumed = result.status === "approved" ? await continueAfterApproval(result.runId, nodeId) : undefined;
      return { ...result, ...(resumed ? { resumed } : {}) };
    },
  };
}

function disabled(reason: string): StudioOperationRuntime {
  const capability: OperationalCapability = { enabled: false, reason };
  const refuse = async () => {
    throw Object.assign(new Error(reason), { code: "STUDIO_OPERATIONS_DISABLED" });
  };
  return {
    capability,
    describe: () => capability,
    startRun: refuse,
    resumeRun: refuse,
    retryRun: refuse,
    cancelRun: refuse,
    resolveApproval: refuse,
  };
}

export function demoOperationRuntime(): StudioOperationRuntime {
  return disabled("Demonstration mode does not execute Workflows or resolve Approvals. Start Studio with --project <dir> and a trusted host.");
}

export function verifyApprovalFingerprint(runId: string, nodeId: string, revision: number, subject: unknown, expected: string): boolean {
  try {
    return fingerprintApprovalSubject(runId, nodeId, revision, subject) === expected;
  } catch {
    return false;
  }
}
