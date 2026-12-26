import { createHash, randomUUID } from "node:crypto";
import { fingerprintApprovalSubject } from "@aao/approval";
import { createFileDurabilityStore, isStoreVersionError, releaseFileStoreLock, type DurabilityStore, type DurableBackend, type DurableJobPayload, type DurableTransaction } from "@aao/durability";
import { inspectProject, projectFile, type ProjectManifest } from "@aao/framework/project";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import { RunIdSchema, type ApprovalFieldValue, type ApprovalProvenance, type JsonValue, type Principal } from "@aao/contracts";
import { FRAMEWORK_PIN } from "./pin.js";
import { consumeToken } from "../remote/ledger.js";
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
  /** The project's shared backend (ADR-051). With it, Studio only decides and queues. Workers execute. */
  readonly backend?: DurableBackend;
  /** Ends the database connections of both hosts. */
  close?(): Promise<void>;
  describe(): OperationalCapability;
  startRun(identity: StudioBoundIdentity, input: { workflowId: string; runId?: string; values: Record<string, unknown>; idempotencyKey?: string }): Promise<unknown>;
  resumeRun(identity: StudioBoundIdentity, runId: string): Promise<unknown>;
  /** Retries the failed external write of a FAILED Run under its existing Approval (ADR-049). */
  retryRun(identity: StudioBoundIdentity, runId: string): Promise<unknown>;
  cancelRun(identity: StudioBoundIdentity, runId: string): Promise<unknown>;
  resolveApproval(identity: StudioBoundIdentity, input: { approvalId: string; decision: "approved" | "rejected"; expectedFingerprint: string; reason?: string; changes?: readonly { path: string; value: ApprovalFieldValue }[] }, provenance?: ApprovalProvenance, link?: RemoteLink): Promise<unknown>;
}

/** A remote link that this decision uses up. With a shared backend, both commit together. */
export interface RemoteLink { readonly tokenId: string; readonly expiresAt: number; readonly usedAt: number }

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
      if (root) releaseFileStoreLock(root);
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

const linkUsed = () => Object.assign(new Error("This link was already used. Nothing was done."), { code: "REMOTE_APPROVAL_USED" });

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
  let requester: TrustedHost;
  let reviewer: TrustedHost | undefined;
  try {
    requester = await loadTrustedHost(projectRoot, manifest.host.entry);
  } catch (error) {
    if (isStoreVersionError(error)) throw error;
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
  const backend = requester.durability;
  if (reviewer && Boolean(backend) !== Boolean(reviewer.durability)) {
    return { ...disabled("The requester and reviewer hosts must use the same durable backend."), ...(backend ? { backend } : {}) };
  }
  if (backend) {
    try { await backend.check(); } catch (error) {
      // Another version of AAO owns this store. Studio must not start beside it, not even to show it.
      if (isStoreVersionError(error)) { await backend.close().catch(() => undefined); throw error; }
      // The backend stays attached, so inspection reports it as unavailable and never falls back to local files.
      // Only a wrong setup is a plain error. A driver error has a code, and its text is never shown.
      const reason = error instanceof Error && !("code" in error) ? error.message.slice(0, 200) : "The durable backend is not reachable. Start the database, then start Studio again.";
      return { ...disabled(reason), backend };
    }
  }
  const capability: OperationalCapability = {
    enabled: true,
    reason: "Mutations delegate to the project-selected trusted host and the canonical Framework API.",
    requester: { id: requester.attestedPrincipal.id, hostEntry: manifest.host.entry },
    ...(reviewer?.attestedPrincipal
      ? { reviewer: { id: reviewer.attestedPrincipal.id, hostEntry: manifest.host.reviewEntry! } }
      : {}),
  };

  const hostFor = async (identity: StudioBoundIdentity): Promise<TrustedHost> => {
    if (identity.authority === "execute" && identity.hostEntry === manifest.host.entry) return requester;
    if (identity.authority === "review" && reviewer && identity.hostEntry === manifest.host.reviewEntry) return reviewer;
    throw Object.assign(new Error("This session is not bound to a trusted operational host."), { code: "STUDIO_FORBIDDEN" });
  };
  return createOperations({
    projectRoot, manifest, capability, hostFor, requester, storeRoot,
    ...(backend ? { backend, close: async () => { await Promise.all([...new Set([backend, reviewer?.durability])].map((item) => item?.close())); } } : {}),
  });
}

export interface OperationSetup {
  readonly projectRoot: string;
  readonly manifest: ProjectManifest;
  readonly capability: OperationalCapability;
  /** The trusted host that acts as this identity. It throws `STUDIO_FORBIDDEN` if there is none. `involves` names others that the work is about. */
  readonly hostFor: (identity: StudioBoundIdentity, involves?: readonly string[]) => Promise<TrustedHost>;
  readonly backend?: DurableBackend;
  readonly close?: () => Promise<void>;
  /** File mode only: this process executes too, always on the one requester host. */
  readonly requester?: TrustedHost;
  readonly storeRoot?: () => string | undefined;
}

/** The Studio operations over any source of trusted hosts: the two fixed local ones, or one per request in hosted mode (ADR-052). */
export function createOperations(setup: OperationSetup): StudioOperationRuntime {
  const { projectRoot, manifest, capability, hostFor, backend, requester, storeRoot = () => undefined } = setup;

  const requirePrincipal = (identity: StudioBoundIdentity, host: TrustedHost): Principal => {
    if (!host.attestedPrincipal) throw Object.assign(new Error("Trusted host has no attested principal."), { code: "STUDIO_FORBIDDEN" });
    if (host.attestedPrincipal.id !== identity.principal.id || host.attestedPrincipal.type !== identity.principal.type) {
      throw Object.assign(new Error("Session identity does not match the host-attested principal."), { code: "STUDIO_FORBIDDEN" });
    }
    return host.attestedPrincipal;
  };

  const registered = (view: { workflowId: string; workflowVersion: string } | undefined) => {
    if (!view) throw Object.assign(new Error("Unknown run."), { code: "STUDIO_NOT_FOUND" });
    const item = manifest.workflows.find((entry) => entry.id === view.workflowId && entry.version === view.workflowVersion);
    if (!item) throw Object.assign(new Error("Resume requires the original registered workflow identity."), { code: "STUDIO_INVALID_REQUEST" });
    const source = readWorkflowSource(projectRoot, item.source);
    const compiled = compileWorkflowSource(source.text, source.format);
    if (!compiled.ok) throw Object.assign(new Error("Registered workflow failed canonical compilation."), { code: "STUDIO_INVALID_REQUEST" });
    return { item, workflow: compiled.plan.workflow };
  };
  const prepareRegistered = async (host: TrustedHost, runId: string) => registered(await host.app.runs.inspect(runId));
  const allowsAutoResume = (workflow: { nodes: readonly { id: string; config: unknown }[] }, nodeId: string) =>
    (workflow.nodes.find((candidate) => candidate.id === nodeId)?.config as { autoResumeOnApproval?: unknown } | undefined)?.autoResumeOnApproval === true;
  const resumeWith = async (runId: string, trigger: "manual" | "approval" | "retry") => {
    const { item, workflow } = await prepareRegistered(requester!, runId);
    return withWriter(storeRoot, async () => {
      const prepared = requester!.app.prepareWorkflow(workflow);
      return executionResult(runId, item.id, item.version, prepared.planFingerprint, await prepared.resume(runId, { trigger }));
    });
  };
  /**
   * Queues the approved Run in the transaction that records the approval, so
   * "approved, but nobody resumes it" cannot be stored (ADR-051).
   */
  const queueApproved = async (shared: DurableBackend, transaction: DurableTransaction, approval: { runId: string; approvalId: string }, nodeId: string) => {
    const { item, workflow } = registered(await shared.store.getRun(approval.runId));
    if (!allowsAutoResume(workflow, nodeId)) return undefined;
    await transaction.enqueue({ runId: approval.runId, workflowId: item.id, workflowVersion: item.version, payload: { kind: "resume", trigger: "approval", approvalId: approval.approvalId } });
    return { status: "QUEUED", failureCode: null };
  };
  /**
   * Continues a Run whose Approval Node allows it (ADR-049). The decision is
   * already durable, so nothing that happens here can undo it or fail it.
   * The Run continues on the requester's host, never on the reviewer's.
   */
  const continueAfterApproval = async (runId: string, nodeId: string): Promise<{ status: string; failureCode: string | null } | undefined> => {
    try {
      const { workflow } = await prepareRegistered(requester!, runId);
      if (!allowsAutoResume(workflow, nodeId)) return undefined;
      const { status, failureCode } = await resumeWith(runId, "approval");
      return { status, failureCode };
    } catch (error) {
      return { status: "UNKNOWN", failureCode: publicOperationError(error).code };
    }
  };

  /** Only the person or key that started a Run may continue, retry, or cancel it. The stored Run says who that is. */
  const requireOwner = async (shared: DurableBackend, host: TrustedHost, runId: string) => {
    const owner = (await shared.store.getRun(runId))?.requester;
    if (owner?.id !== host.attestedPrincipal?.id || owner?.type !== host.attestedPrincipal?.type) {
      throw Object.assign(new Error("Only the requester of this Run can do that."), { code: "STUDIO_FORBIDDEN" });
    }
  };

  /**
   * Queues the next step of an existing Run for a worker (ADR-051). One
   * transaction reads the Run and adds the job, so two requests cannot both
   * add one. A Run that already has a job, or nothing to continue, gets none.
   */
  const queueStep = (shared: DurableBackend, host: TrustedHost, runId: string, step: (current: { status: string; sequence: number; approval?: string; parked: boolean }) => DurableJobPayload | undefined) =>
    shared.transact({ runId }, async (transaction) => {
      const checkpoint = await shared.store.getLatestCheckpoint(runId);
      const { item, workflow } = registered(checkpoint);
      await requireOwner(shared, host, runId);
      const planFingerprint = host.app.prepareWorkflow(workflow).planFingerprint;
      const snapshot = checkpoint!.executionSnapshot;
      const answer = (status: string) => ({ runId, workflow: { id: item.id, version: item.version }, planFingerprint, status, failureCode: null as string | null });
      if ((await transaction.activeJobs()).length > 0) return answer("QUEUED");
      const approval = snapshot.wait ? shared.store.approvals.get(snapshot.wait.referenceId)?.status : undefined;
      const payload = step({ status: snapshot.run.status, sequence: checkpoint!.sequence, ...(approval ? { approval } : {}), parked: (await shared.queue.latest([runId])).get(runId)?.state === "parked" });
      if (!payload) return { ...answer(snapshot.run.status), failureCode: checkpoint!.failure?.executorFailure?.code ?? checkpoint!.failure?.code ?? null };
      await transaction.enqueue({ runId, workflowId: item.id, workflowVersion: item.version, payload });
      return answer("QUEUED");
    });

  return {
    capability,
    ...(backend ? { backend } : {}),
    ...(setup.close ? { close: setup.close } : {}),
    get durabilityRoot() { return backend ? undefined : storeRoot(); },
    describe: () => capability,
    async startRun(identity, input) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Inspection sessions cannot start Workflows."), { code: "STUDIO_FORBIDDEN" });
      const host = await hostFor(identity);
      const principal = requirePrincipal(identity, host);
      const matches = manifest.workflows.filter((item) => item.id === input.workflowId);
      if (matches.length !== 1) throw Object.assign(new Error("Select one registered workflow."), { code: "STUDIO_INVALID_REQUEST" });
      const item = matches[0]!;
      const source = readWorkflowSource(projectRoot, item.source);
      const compiled = compileWorkflowSource(source.text, source.format);
      if (!compiled.ok) throw Object.assign(new Error("Registered workflow failed canonical compilation."), { code: "STUDIO_INVALID_REQUEST" });
      if (input.values === null || typeof input.values !== "object" || Array.isArray(input.values)) {
        throw Object.assign(new Error("Workflow input must be a JSON object."), { code: "STUDIO_INVALID_REQUEST" });
      }
      const runId = input.runId ?? randomUUID();
      if (backend) {
        if (!RunIdSchema.safeParse(runId).success) throw Object.assign(new Error("The Run ID is not valid."), { code: "STUDIO_INVALID_REQUEST" });
        const { planFingerprint } = host.app.prepareWorkflow(compiled.plan.workflow);
        const answer = { runId, workflow: { id: item.id, version: item.version }, planFingerprint };
        return backend.transact({ runId }, async (transaction) => {
          if (input.idempotencyKey !== undefined) {
            const hash = (value: string) => createHash("sha256").update(value).digest("hex");
            const { first, runId: earlier } = await transaction.startOnce({ requesterId: principal.id, keyHash: hash(input.idempotencyKey), digest: hash(JSON.stringify([item.id, item.version, input.values])) });
            if (!first) return { ...answer, runId: earlier, status: "REPEATED", failureCode: null };
          }
          if (await backend.store.getRun(runId)) return { ...answer, status: "UNKNOWN", failureCode: "DURABLE_RUN_ALREADY_EXISTS" };
          await transaction.enqueue({ runId, workflowId: item.id, workflowVersion: item.version, requester: principal, payload: { kind: "start", values: input.values as never } });
          return { ...answer, status: "QUEUED", failureCode: null };
        });
      }
      return withWriter(storeRoot, async () => {
        const prepared = host.app.prepareWorkflow(compiled.plan.workflow);
        const result = await prepared.execute({
          runId,
          initialState: { runId, revision: 0, values: { request: input.values as never } },
        });
        return executionResult(runId, item.id, item.version, prepared.planFingerprint, result);
      });
    },
    async resumeRun(identity, runId) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Resume requires the original requester host identity."), { code: "STUDIO_FORBIDDEN" });
      const host = await hostFor(identity);
      requirePrincipal(identity, host);
      if (backend) {
        return queueStep(backend, host, runId, ({ status, approval }) =>
          ["COMPLETED", "FAILED", "CANCELLED"].includes(status) || approval === "pending" ? undefined : { kind: "resume", trigger: "manual" });
      }
      return resumeWith(runId, "manual");
    },
    async retryRun(identity, runId) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Retry requires the original requester host identity."), { code: "STUDIO_FORBIDDEN" });
      const host = await hostFor(identity);
      requirePrincipal(identity, host);
      if (backend) {
        // The worker proves whether the write may run again. A refusal parks the job, and Studio shows its code.
        return queueStep(backend, host, runId, ({ status, sequence, parked }) => {
          // After a crash the Run is still RUNNING. If no worker may continue it, a person can.
          if (status !== "FAILED" && !(status === "RUNNING" && parked)) throw Object.assign(new Error(RETRY_REFUSALS.DURABILITY_RETRY_NOT_ALLOWED), { code: "DURABILITY_RETRY_NOT_ALLOWED" });
          return { kind: "retry", fromSequence: sequence };
        });
      }
      const result = await resumeWith(runId, "retry");
      if (result.failureCode?.startsWith("DURABILITY_RETRY_")) {
        throw Object.assign(new Error(RETRY_REFUSALS[result.failureCode] ?? "This write cannot be retried. Nothing was sent."), { code: result.failureCode });
      }
      return result;
    },
    async cancelRun(identity, runId) {
      if (identity.authority !== "execute") throw Object.assign(new Error("Cancellation requires the requester host identity."), { code: "STUDIO_FORBIDDEN" });
      const host = await hostFor(identity);
      requirePrincipal(identity, host);
      if (backend) {
        return backend.transact({ runId }, async (transaction) => {
          const checkpoint = await backend.store.getLatestCheckpoint(runId);
          const { item } = registered(checkpoint);
          await requireOwner(backend, host, runId);
          const result = await host.app.cancel(runId);
          if (!result.ok) throw Object.assign(new Error(result.failure.message), { code: result.failure.code });
          // A running worker sees the request at its next step. Without one, a job applies it.
          if (!["COMPLETED", "FAILED", "CANCELLED"].includes(checkpoint!.executionSnapshot.run.status) && (await transaction.activeJobs()).length === 0) {
            await transaction.enqueue({ runId, workflowId: item.id, workflowVersion: item.version, payload: { kind: "resume", trigger: "manual" } });
          }
          return { runId, cancelled: true };
        });
      }
      return withWriter(storeRoot, async () => {
        const result = await host.app.cancel(runId);
        if (!result.ok) throw Object.assign(new Error(result.failure.message), { code: result.failure.code });
        return { runId, cancelled: true };
      });
    },
    // The one decision path. Studio and remote links both use it; `provenance` only records which one did.
    async resolveApproval(identity, input, provenance = { channel: "studio" }, link) {
      if (identity.authority !== "review") throw Object.assign(new Error("Approval resolution requires the reviewer host identity."), { code: "STUDIO_FORBIDDEN" });
      const requestedBy = backend ? (await backend.snapshot({ approvalId: input.approvalId })).approvals.get(input.approvalId)?.requestedBy : undefined;
      const host = await hostFor(identity, requestedBy ? [requestedBy.id] : []);
      const principal = requirePrincipal(identity, host);
      /** Checks what the reviewer saw against the stored Run, then decides. Refusals of the decision itself are returned, so their Audit is kept. */
      const decide = async (store: DurabilityStore | undefined) => {
      const current = host.app.approvals.get(input.approvalId);
      if (!current) throw Object.assign(new Error("Unknown approval."), { code: "STUDIO_NOT_FOUND" });
      if (current.requestFingerprint !== input.expectedFingerprint) {
        throw Object.assign(new Error("The reviewed fingerprint does not match the current Approval record."), { code: "STUDIO_STALE_PROPOSAL" });
      }
      let reviewed: { revision: number; subject: JsonValue } | undefined;
      if (store) {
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
          ok: true as const,
          nodeId: record.nodeId,
          decided: {
            runId: record.runId,
            approvalId: record.approvalId,
            status: record.status,
            requestFingerprint: record.requestFingerprint,
            resolvedBy: record.resolvedBy,
            resolvedAt: record.resolvedAt,
          },
        };
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String((error as { code: string }).code) : "APPROVAL_RESOLUTION_FAILED";
        return { ok: false as const, error: Object.assign(new Error(EDIT_REFUSALS[code] ?? "Approval decision was refused by canonical Governance."), { code }) };
      }
      };

      if (host.durability) {
        const shared = host.durability;
        const outcome = await shared.transact({ approvalId: input.approvalId }, async (transaction) => {
          if (link && !(await transaction.consumeRemoteToken(link.tokenId, link.expiresAt))) throw linkUsed();
          const answer = await decide(shared.store);
          return { answer, resumed: answer.ok && answer.decided.status === "approved" ? await queueApproved(shared, transaction, answer.decided, answer.nodeId) : undefined };
        }).catch((error: unknown) => {
          throw (error as { code?: string }).code === "DURABLE_RUN_NOT_FOUND" ? Object.assign(new Error("Unknown approval."), { code: "STUDIO_NOT_FOUND" }) : error;
        });
        if (!outcome.answer.ok) throw outcome.answer.error;
        return { ...outcome.answer.decided, ...(outcome.resumed ? { resumed: outcome.resumed } : {}) };
      }

      const answer = await withWriter(storeRoot, () => {
        const root = storeRoot();
        // Used up before the decision: a crash in between costs the link, never a second decision.
        if (link && (!root || !consumeToken(root, link.tokenId, link.expiresAt, link.usedAt))) throw linkUsed();
        return decide(root ? createFileDurabilityStore({ root, access: "readonly" }) : undefined);
      });
      if (!answer.ok) throw answer.error;
      const resumed = answer.decided.status === "approved" ? await continueAfterApproval(answer.decided.runId, answer.nodeId) : undefined;
      return { ...answer.decided, ...(resumed ? { resumed } : {}) };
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
