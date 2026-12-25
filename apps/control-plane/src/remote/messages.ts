import { createHmac } from "node:crypto";
import type { OutboxField } from "@aao/approval";

/** One approval request, independent of where it is sent. */
export interface RemoteApprovalRequest {
  readonly project: { id: string; name: string };
  readonly tenant?: { id: string; name: string };
  readonly runId: string;
  readonly approvalId: string;
  readonly payloadDigest: string;
  readonly reviewerId: string;
  readonly requestedBy: string;
  readonly expiresAt: string;
  /** Text of `brief.md`. It contains agent output and stays plain text everywhere. */
  readonly summary: string;
  readonly change: { operation: string; target: { system: string; resourceType: string; resourceId: string }; before: unknown; after: unknown; payload: unknown; fields: readonly OutboxField[] };
  readonly links: { approve: string; reject: string; studio: string };
  /** Absent in hosted mode: a receiver that holds a token cannot prove which person decided. */
  readonly callback?: { url: string; approveToken: string; rejectToken: string };
}
export interface OutboundMessage { readonly body: string; readonly headers: Record<string, string> }

/** Signed JSON for any receiver. The signature covers the timestamp and the exact body. */
export function formatWebhook(request: RemoteApprovalRequest, secret: string, now: number): OutboundMessage {
  const body = JSON.stringify({ schemaVersion: 1, type: "aao.approval.requested", ...request });
  const timestamp = Math.floor(now / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return { body, headers: { "content-type": "application/json", "x-aao-signature": `t=${timestamp},v1=${signature}` } };
}

const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value) ?? "—");
const lines = (value: unknown) => (Array.isArray(value) ? value.map(text).join(", ") || "(none)" : text(value));
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const plain = (value: string, max: number) => ({ type: "plain_text", text: cut(value, max) || "—", emoji: false });

/**
 * Slack Block Kit message for an incoming webhook. The buttons are links, so
 * Slack holds no signing secret and calls nothing. All case data is
 * `plain_text`, so it cannot add links, mentions, or formatting.
 */
export function formatSlack(request: RemoteApprovalRequest): OutboundMessage {
  const { change, links } = request;
  // A single choice fits in one line next to its old value. Everything else gets its own block.
  const typed = change.fields.length > 1 || change.fields.some((field) => field.type !== "choice");
  const button = (label: string, url: string, style?: "primary" | "danger") => ({ type: "button", text: plain(label, 75), url, ...(style ? { style } : {}) });
  const body = JSON.stringify({
    text: "AAO needs an approval decision.",
    unfurl_links: false,
    unfurl_media: false,
    blocks: [
      { type: "header", text: plain(`Approval needed: ${request.project.name}`, 150) },
      { type: "section", text: plain(request.summary, 2_900) },
      { type: "section", fields: [
        plain(`Action\n${change.operation}`, 1_900),
        plain(`Target\n${change.target.system} ${change.target.resourceType}/${change.target.resourceId}`, 1_900),
        ...(typed ? [] : [plain(`Now\n${text(change.before)}`, 1_900), plain(`Proposed\n${text(change.after)}`, 1_900)]),
      ] },
      ...(typed ? change.fields.slice(0, 20).map((field) => ({ type: "section", text: plain(`${field.path}\n${lines(field.proposed)}`, 2_900) })) : []),
      { type: "actions", elements: [button("Review and approve", links.approve, "primary"), button("Review and reject", links.reject, "danger"), button("Edit in Studio", links.studio)] },
      { type: "context", elements: [plain(`For ${request.reviewerId}. Requested by ${request.requestedBy}. Links expire at ${request.expiresAt} and work once.`, 1_900)] },
    ],
  });
  return { body, headers: { "content-type": "application/json" } };
}
