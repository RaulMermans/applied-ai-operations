import { createHash } from "node:crypto";
import type { JsonObject, ToolHandlerResult, ToolReconcileResult } from "@aao/framework";
import { GITHUB_ISSUES_LIMITS as LIMITS, TRIAGE_PRIORITIES, priorityLabel, type TriagePriority } from "./limits.js";
import type { GitHubComment, GitHubFailureReason, GitHubIssueRef, GitHubIssuesProvider, GitHubProviderContext, GitHubResult } from "./provider.js";

/** The approved change. Everything but `priority`, `labels`, and `commentBody` is locked. */
export interface TriageArguments extends GitHubIssueRef {
  readonly actionType: "apply_triage";
  /** The issue as the proposal was written for it. A changed title or text refuses the write. */
  readonly issueDigest: string;
  readonly observedAt: string;
  readonly previous: { readonly priority: string | null; readonly labels: readonly string[] };
  readonly priority: TriagePriority;
  readonly labels: readonly string[];
  readonly commentBody: string;
}

/** AAO's name for the issue. AAO identifiers allow fewer characters than repository names, so an unusual one is named by its hash. */
export function issueResourceId({ owner, repo, issueNumber }: GitHubIssueRef): string {
  const name = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/.test(repo) ? repo : `repo-${createHash("sha256").update(repo).digest("hex").slice(0, 16)}`;
  const login = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(owner) ? owner : `owner-${createHash("sha256").update(owner).digest("hex").slice(0, 16)}`;
  return `${login}:${name}:${issueNumber}`;
}

const FAILURE: Record<GitHubFailureReason, string> = {
  not_found: "NOT_FOUND",
  unauthorized: "PROVIDER_UNAUTHORIZED",
  forbidden: "PROVIDER_FORBIDDEN",
  rejected: "PROVIDER_REJECTED",
  rate_limited: "RATE_LIMITED",
  unavailable: "UNAVAILABLE",
  malformed: "MALFORMED_PROVIDER_RESPONSE",
  outcome_unknown: "EXTERNAL_OUTCOME_UNKNOWN",
  forbidden_repository: "FORBIDDEN_REPOSITORY",
};
const DAY_MS = 86_400_000;
type Failed = Extract<GitHubResult<unknown>, { status: "failed" }>;
export function failure({ reason, retryAfterMs }: Failed): Extract<ToolHandlerResult, { ok: false }> {
  const transient = reason === "unavailable" || reason === "rate_limited";
  return { ok: false, code: FAILURE[reason], ...(transient ? { retryable: true as const } : {}), ...(transient && retryAfterMs !== undefined ? { retryAfterMs: Math.min(DAY_MS, Math.max(0, Math.ceil(retryAfterMs))) } : {}) };
}

/** Identifies one approved write. The same execution with the same payload always has the same marker. */
export function triageMarker(toolExecutionId: string, args: TriageArguments): string {
  const { owner, repo, issueNumber, issueDigest, priority, labels, commentBody } = args;
  const digest = createHash("sha256").update(JSON.stringify(["aao.github-triage.v1", toolExecutionId, owner, repo, issueNumber, issueDigest, priority, labels, commentBody])).digest("hex");
  return `<!-- aao-triage:${digest} -->`;
}
const MARKER_LIKE = /<!--\s*aao-triage:/i;
const normalized = (value: string) => value.replace(/\r\n?/g, "\n").trim();
export const triageComment = (toolExecutionId: string, args: TriageArguments) => `${normalized(args.commentBody)}\n\n${triageMarker(toolExecutionId, args)}`;

/** A comment that was already sent can only be newer than the read. Five minutes cover clocks that differ. */
const searchFrom = (args: TriageArguments) => new Date(Date.parse(args.observedAt) - 5 * 60_000).toISOString();

type Prior = { kind: "posted"; comment: GitHubComment } | { kind: "absent" } | { kind: "unclear" } | { kind: "failed"; failure: Failed };
async function findPrior(provider: GitHubIssuesProvider, toolExecutionId: string, args: TriageArguments, context: GitHubProviderContext): Promise<Prior> {
  const found = await provider.findComments(args, triageMarker(toolExecutionId, args), searchFrom(args), context);
  if (found.status === "failed") return { kind: "failed", failure: found };
  const [comment, ...others] = found.value.comments;
  if (comment && others.length === 0 && normalized(comment.body) === triageComment(toolExecutionId, args)) return { kind: "posted", comment };
  return comment || !found.value.complete ? { kind: "unclear" } : { kind: "absent" };
}

const output = (args: TriageArguments, comment: GitHubComment, reconciled: boolean): JsonObject => ({
  owner: args.owner, repo: args.repo, issueNumber: args.issueNumber, priority: args.priority, labels: [...args.labels],
  commentId: comment.id, commentUrl: comment.url, reconciled, verified: true,
});

function isValid(args: TriageArguments): boolean {
  return args.actionType === "apply_triage" && (TRIAGE_PRIORITIES as readonly string[]).includes(args.priority)
    && args.labels.length <= LIMITS.maxLabels && args.commentBody.trim().length > 0 && args.commentBody.length <= LIMITS.maxCommentChars
    && !MARKER_LIKE.test(args.commentBody) && !Number.isNaN(Date.parse(args.observedAt));
}

/**
 * Labels first, because repeating them changes nothing. The comment comes
 * last, so its marker proves the whole change. Only an unclear answer to the
 * comment itself is an unknown outcome.
 */
export async function applyTriage(provider: GitHubIssuesProvider, toolExecutionId: string, args: TriageArguments, context: GitHubProviderContext): Promise<ToolHandlerResult> {
  if (!isValid(args)) return { ok: false, code: "INVALID_TRIAGE" };
  const prior = await findPrior(provider, toolExecutionId, args, context);
  if (prior.kind === "failed") return failure(prior.failure);
  if (prior.kind === "unclear") return { ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" };
  if (prior.kind === "posted") return { ok: true, output: output(args, prior.comment, true) };

  const issue = await provider.getIssue(args, context);
  if (issue.status === "failed") return failure(issue);
  const { state, isPullRequest, contentDigest, labels: present } = issue.value;
  if (state !== "open" || isPullRequest || contentDigest !== args.issueDigest) return { ok: false, code: "PRECONDITION_FAILED" };
  const known = await provider.listLabels(args, context);
  if (known.status === "failed") return failure(known);
  const wanted = [priorityLabel(args.priority), ...args.labels];
  if (wanted.some((label) => !known.value.includes(label))) return { ok: false, code: "LABEL_NOT_FOUND" };

  let changed = false;
  const missing = wanted.filter((label) => !present.includes(label));
  if (missing.length > 0) {
    const added = await provider.addLabels(args, missing, context);
    if (added.status === "failed") return failure(added);
    changed = true;
  }
  // Only the priority that the reviewer saw as the current one is replaced.
  const { priority: old } = args.previous;
  if (old !== null && old !== args.priority && present.includes(priorityLabel(old))) {
    const removed = await provider.removeLabel(args, priorityLabel(old), context);
    if (removed.status === "failed") return failure(removed);
    changed = true;
  }

  const body = triageComment(toolExecutionId, args);
  const created = await provider.createComment(args, body, context);
  if (created.status === "failed") {
    const refused = failure(created);
    // The labels are already on the issue. The code says so, because "refused" alone would be wrong.
    return changed && !refused.retryable && created.reason !== "outcome_unknown" ? { ok: false, code: "LABELS_SET_COMMENT_REFUSED" } : refused;
  }
  if (normalized(created.value.body) !== body) return { ok: false, code: "EXTERNAL_OUTCOME_UNKNOWN" };
  return { ok: true, output: output(args, created.value, false) };
}

/** Reads only. The labels were set before the comment was sent, so the comment proves both. */
export async function reconcileTriage(provider: GitHubIssuesProvider, toolExecutionId: string, args: TriageArguments, context: GitHubProviderContext): Promise<ToolReconcileResult> {
  const prior = await findPrior(provider, toolExecutionId, args, context);
  if (prior.kind === "posted") return { status: "applied", output: output(args, prior.comment, true) };
  return { status: prior.kind === "absent" ? "not_applied" : "indeterminate" };
}
