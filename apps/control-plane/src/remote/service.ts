import type { GovernedExternalActionProposal } from "@aao/contracts";
import type { StudioOperationRuntime } from "../studio/operations.js";
import type { StudioAggregation, StudioApprovalDetail } from "../studio/project-source.js";
import type { RemoteApprovalConfig } from "./config.js";
import { isTokenUsed, readDelivery, recordDelivery, type RemoteDelivery } from "./ledger.js";
import { formatSlack, formatWebhook, type RemoteApprovalRequest } from "./messages.js";
import { signRemoteToken, verifyRemoteToken, type RemoteApprovalClaims } from "./token.js";

const DELIVERY_TIMEOUT_MS = 5_000;
const MAX_SUMMARY = 4_000;

export interface RemoteApprovals {
  readonly publicOrigin: string;
  readonly port: number;
  /** Sends the request for one pending Approval. A failed delivery is recorded and never affects the Run. */
  send(approvalId: string): Promise<RemoteDelivery>;
  /** Sends the request if the Run now waits for an Approval. */
  sendForRun(runId: string): Promise<void>;
  /** Sends the request for every waiting Approval that has none. Workers never send, so a shared backend needs this. */
  sendWaiting(): Promise<void>;
  delivery(approvalId: string): Promise<RemoteDelivery | undefined>;
  /** `actorId` is the signed-in person in hosted mode. Local mode has none, and there the link is the only proof. */
  preview(token: unknown, actorId?: string): Promise<unknown>;
  decide(token: unknown, reason: unknown, actorId?: string): Promise<unknown>;
}

/** A tenant of a hosted installation (ADR-052). A link there proves nothing by itself: the person it names must be signed in. */
export interface RemoteTenant {
  readonly id: string;
  readonly name: string;
  /** Everyone who may decide on a Run of this requester. Each gets their own link. */
  reviewersFor(requesterId: string): Promise<readonly string[]>;
}

const refuse = (code: string, message: string) => Object.assign(new Error(message), { code });
const stale = () => refuse("REMOTE_APPROVAL_STALE", "This request was already decided or has changed. Nothing was done.");

/**
 * Remote decisions (ADR-050). This module authenticates a link. It decides
 * nothing: every decision goes through `operations.resolveApproval`, the same
 * path Studio uses, with the reviewer that the link names.
 */
export function createRemoteApprovals(options: {
  config: RemoteApprovalConfig;
  operations: StudioOperationRuntime;
  studio: StudioAggregation;
  studioUrl: string;
  tenant?: RemoteTenant;
  now?: () => number;
}): RemoteApprovals {
  const { config, operations, studio, studioUrl, tenant } = options;
  const now = options.now ?? Date.now;
  const reviewer = operations.capability.reviewer;
  if (!operations.capability.enabled || (!reviewer && !tenant)) throw new Error("Remote approvals need a project with a trusted reviewer host.");

  const storeRoot = () => {
    const root = operations.durabilityRoot;
    if (!root) throw refuse("REMOTE_APPROVAL_UNAVAILABLE", "The project store is not available.");
    return root;
  };
  const { backend } = operations;
  const ledger = {
    used: async (id: string, exp: number) => (backend ? backend.remote.isTokenUsed(id) : isTokenUsed(storeRoot(), id, exp)),
    read: async (approvalId: string): Promise<readonly RemoteDelivery[]> => {
      if (backend) return backend.remote.readDeliveries(approvalId);
      const delivery = readDelivery(storeRoot(), approvalId);
      return delivery ? [delivery] : [];
    },
    record: async (delivery: RemoteDelivery) => (backend ? backend.remote.recordDelivery(delivery) : recordDelivery(storeRoot(), delivery)),
  };
  const pending = async (approvalId: string): Promise<StudioApprovalDetail & { subject: GovernedExternalActionProposal }> => {
    const detail = await studio.approval(approvalId);
    if (!detail || detail.status !== "pending" || !detail.resolutionEnabled || !detail.subject) throw stale();
    return detail as StudioApprovalDetail & { subject: GovernedExternalActionProposal };
  };
  const summaryOf = (detail: StudioApprovalDetail) => (detail.workspace?.artifacts.find((item) => item.name === "brief.md")?.content ?? "No case brief is available. Open Studio for the details.").slice(0, MAX_SUMMARY);
  const changeOf = (detail: StudioApprovalDetail & { subject: GovernedExternalActionProposal }): RemoteApprovalRequest["change"] => ({
    operation: detail.subject.operation,
    target: { system: detail.subject.target.system, resourceType: detail.subject.target.resourceType, resourceId: detail.subject.target.resourceId },
    before: detail.diff?.before ?? null,
    after: detail.diff?.after ?? null,
    payload: detail.subject,
    fields: detail.outbox?.fields ?? [],
  });

  const authenticate = (token: unknown): RemoteApprovalClaims => {
    const verified = verifyRemoteToken(config.tokenSecret, token, now());
    if (verified.ok) return verified.claims;
    throw verified.reason === "expired"
      ? refuse("REMOTE_APPROVAL_EXPIRED", "This link has expired. Nothing was done.")
      : refuse("REMOTE_APPROVAL_INVALID", "This link is not valid. Nothing was done.");
  };
  /** The checks both steps share. The binding must still match the live record exactly. */
  const bound = async (claims: RemoteApprovalClaims, actorId: string | undefined) => {
    // Checked first, so nobody else learns anything about the link, and it stays usable for its reviewer.
    if (claims.tenantId !== tenant?.id || (tenant && claims.reviewerId !== actorId)) {
      throw refuse("REMOTE_APPROVAL_FORBIDDEN", tenant ? "This link belongs to someone else. Sign in as the reviewer it was sent to. Nothing was done." : "This link does not belong to this project.");
    }
    if (await ledger.used(claims.id, claims.exp)) throw refuse("REMOTE_APPROVAL_USED", "This link was already used. Nothing was done.");
    if (!tenant && claims.reviewerId !== reviewer!.id) throw refuse("REMOTE_APPROVAL_FORBIDDEN", "This link does not belong to the configured reviewer.");
    const detail = await pending(claims.approvalId);
    if (tenant && !(await tenant.reviewersFor(detail.requestedBy.id)).includes(claims.reviewerId)) throw refuse("REMOTE_APPROVAL_FORBIDDEN", "You may not decide on this Run. Nothing was done.");
    if (detail.runId !== claims.runId || detail.requestFingerprint !== claims.payloadDigest) throw stale();
    return detail;
  };

  const reviewersOf = async (requesterId: string) => (tenant ? tenant.reviewersFor(requesterId) : [reviewer!.id]);
  const send = async (approvalId: string): Promise<RemoteDelivery> => {
    const detail = await pending(approvalId);
    const reviewers = await reviewersOf(detail.requestedBy.id);
    if (reviewers.length === 0) throw refuse("REMOTE_APPROVAL_UNAVAILABLE", "Nobody else with the reviewer role has signed in yet.");
    const deliveries: RemoteDelivery[] = [];
    for (const reviewerId of reviewers) deliveries.push(await sendTo(detail, reviewerId));
    return deliveries.find((item) => item.status === "failed") ?? deliveries[0]!;
  };

  const sendTo = async (detail: Awaited<ReturnType<typeof pending>>, reviewerId: string): Promise<RemoteDelivery> => {
    const { approvalId } = detail;
    const project = await studio.project();
    const issuedAt = now();
    const exp = issuedAt + config.ttlMinutes * 60_000;
    const token = (action: RemoteApprovalClaims["action"], channel: RemoteApprovalClaims["channel"]) => signRemoteToken(config.tokenSecret, {
      ...(tenant ? { tenantId: tenant.id } : {}), runId: detail.runId, approvalId, reviewerId, payloadDigest: detail.requestFingerprint, action, channel, iat: issuedAt, exp,
    }).token;
    // The fragment is never sent to a server, so tokens stay out of proxy and access logs.
    const link = (action: RemoteApprovalClaims["action"]) => `${config.publicOrigin}/approve#${token(action, "remote-link")}`;
    const request: RemoteApprovalRequest = {
      project: { id: project.projectId, name: project.name },
      ...(tenant ? { tenant: { id: tenant.id, name: tenant.name } } : {}),
      runId: detail.runId,
      approvalId,
      payloadDigest: detail.requestFingerprint,
      reviewerId,
      requestedBy: detail.requestedBy.id,
      expiresAt: new Date(exp).toISOString(),
      summary: summaryOf(detail),
      change: changeOf(detail),
      links: { approve: link("approve"), reject: link("reject"), studio: `${studioUrl}#/approvals/${encodeURIComponent(approvalId)}` },
      ...(tenant ? {} : { callback: { url: `${config.publicOrigin}/api/v1/remote/decision`, approveToken: token("approve", "remote-webhook"), rejectToken: token("reject", "remote-webhook") } }),
    };
    const message = config.format === "slack" ? formatSlack(request) : formatWebhook(request, config.webhookSecret!, issuedAt);
    let status: RemoteDelivery["status"] = "failed";
    try {
      const response = await fetch(config.webhookUrl, { method: "POST", body: message.body, headers: message.headers, redirect: "error", signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS) });
      await response.body?.cancel();
      if (response.ok) status = "sent";
    } catch {
      // Recorded as failed. The error can contain the webhook address, which may itself be a secret.
    }
    const delivery: RemoteDelivery = { schemaVersion: 1, approvalId, reviewerId, format: config.format, status, attemptedAt: new Date(issuedAt).toISOString(), expiresAt: request.expiresAt };
    await ledger.record(delivery);
    return delivery;
  };

  const sendUnsent = async (selected: (item: { runId: string }) => boolean) => {
    const waiting = await studio.approvals({ pendingOnly: true }).then((items) => items.filter(selected), () => []);
    for (const item of waiting) {
      try {
        const asked = new Set((await ledger.read(item.approvalId)).map((delivery) => delivery.reviewerId));
        // In hosted mode this also reaches a reviewer who signs in for the first time while the Run waits.
        const missing = (await reviewersOf(item.requestedBy.id)).filter((id) => !asked.has(id));
        if (missing.length === 0 || (!tenant && asked.size > 0)) continue;
        const detail = await pending(item.approvalId);
        for (const reviewerId of missing) await sendTo(detail, reviewerId);
      } catch {
        // Somebody may have decided it meanwhile. The others still wait for their request.
      }
    }
  };

  return {
    publicOrigin: config.publicOrigin,
    port: config.port,
    send,
    sendForRun: (runId) => sendUnsent((item) => item.runId === runId),
    sendWaiting: () => sendUnsent(() => true),
    delivery: async (approvalId) => (backend || operations.durabilityRoot ? (await ledger.read(approvalId))[0] : undefined),
    async preview(token, actorId) {
      const claims = authenticate(token);
      const detail = await bound(claims, actorId);
      const { operation, target, before, after, fields } = changeOf(detail);
      return { action: claims.action, reviewerId: claims.reviewerId, requestedBy: detail.requestedBy.id, expiresAt: new Date(claims.exp).toISOString(), summary: summaryOf(detail), change: { operation, target, before, after, fields }, payload: detail.subject };
    },
    async decide(token, reason, actorId) {
      const claims = authenticate(token);
      const text = typeof reason === "string" ? reason.trim() : "";
      if ((reason !== undefined && typeof reason !== "string") || text.length > 1_000) throw refuse("REMOTE_APPROVAL_REASON", "The reason must be text of up to 1000 characters.");
      if (claims.action === "reject" && !text) throw refuse("REMOTE_APPROVAL_REASON", "Give a reason to reject.");
      await bound(claims, actorId);
      const decided = await operations.resolveApproval(
        { principal: { id: claims.reviewerId, type: "user" }, authority: "review", ...(reviewer ? { hostEntry: reviewer.hostEntry } : {}) },
        { approvalId: claims.approvalId, decision: claims.action === "approve" ? "approved" : "rejected", expectedFingerprint: claims.payloadDigest, ...(text ? { reason: text } : {}) },
        { channel: claims.channel, verification: { method: "hmac-sha256", evidenceId: claims.id, issuedAt: new Date(claims.iat).toISOString(), expiresAt: new Date(claims.exp).toISOString() } },
        // `resolveApproval` uses the link up with the decision, so one link can never decide twice.
        { tokenId: claims.id, expiresAt: claims.exp, usedAt: now() },
      );
      const { status, resumed } = decided as { status: string; resumed?: { status: string } };
      return { status, message: status === "rejected"
        ? "The rejection is recorded. Nothing will be changed."
        : !resumed ? "The approval is recorded. The requester continues the work in Studio."
          : resumed.status === "QUEUED" ? "The approval is recorded. The change is queued and will be applied shortly."
          : resumed.status === "COMPLETED" ? "The approval is recorded and the change was applied."
            : "The approval is recorded, but the change is not confirmed. The requester can check it and retry in Studio. You do not need to approve again." };
    },
  };
}
