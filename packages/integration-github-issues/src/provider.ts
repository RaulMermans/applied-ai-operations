export type GitHubFailureReason =
  | "not_found"
  | "unauthorized"
  | "forbidden"
  | "rejected"
  | "rate_limited"
  | "unavailable"
  | "malformed"
  | "outcome_unknown"
  | "forbidden_repository";

export type GitHubResult<T> =
  | { status: "succeeded"; value: T }
  | { status: "failed"; reason: GitHubFailureReason; retryAfterMs?: number };

export interface GitHubIssueRef { readonly owner: string; readonly repo: string; readonly issueNumber: number }

export interface GitHubIssue extends GitHubIssueRef {
  readonly title: string;
  readonly body: string;
  readonly state: string;
  readonly author: string;
  readonly labels: readonly string[];
  readonly isPullRequest: boolean;
  /** SHA-256 of the title and text as GitHub sent them, before anything was shortened. */
  readonly contentDigest: string;
  /** GitHub's own clock when it answered. */
  readonly observedAt: string;
}
export interface GitHubSimilarIssue { readonly number: number; readonly title: string; readonly state: string }
export interface GitHubComment { readonly id: number; readonly body: string; readonly url: string }
export interface GitHubProviderContext { readonly signal?: AbortSignal }

/**
 * Narrow GitHub issue port. The host supplies credentials and transport. The
 * model never sees it. `outcome_unknown` can only come from `createComment`:
 * every other call is a read or can be repeated.
 */
export interface GitHubIssuesProvider {
  getIssue(ref: GitHubIssueRef, context: GitHubProviderContext): Promise<GitHubResult<GitHubIssue>>;
  listLabels(ref: GitHubIssueRef, context: GitHubProviderContext): Promise<GitHubResult<readonly string[]>>;
  searchSimilar(ref: GitHubIssueRef, words: readonly string[], context: GitHubProviderContext): Promise<GitHubResult<readonly GitHubSimilarIssue[]>>;
  /** Comments since `since` that contain `marker`. `complete` is false if there were too many to read. */
  findComments(ref: GitHubIssueRef, marker: string, since: string, context: GitHubProviderContext): Promise<GitHubResult<{ comments: readonly GitHubComment[]; complete: boolean }>>;
  addLabels(ref: GitHubIssueRef, labels: readonly string[], context: GitHubProviderContext): Promise<GitHubResult<null>>;
  removeLabel(ref: GitHubIssueRef, label: string, context: GitHubProviderContext): Promise<GitHubResult<null>>;
  createComment(ref: GitHubIssueRef, body: string, context: GitHubProviderContext): Promise<GitHubResult<GitHubComment>>;
}
