import { defineTool, type GovernedExternalActionProposal, type JsonObject, type JsonValue, type ToolDefinition } from "@aao/framework";
import { GITHUB_ISSUES_PROVIDER_CAPABILITIES } from "./capabilities.js";
import { GITHUB_ISSUES_LIMITS as LIMITS, TRIAGE_PRIORITIES } from "./limits.js";
import type { GitHubIssueRef, GitHubIssuesProvider } from "./provider.js";
import { searchWords } from "./sanitize.js";
import { applyTriage, failure, reconcileTriage, type TriageArguments } from "./triage.js";

export const GITHUB_GET_ISSUE_TOOL_REF = Object.freeze({ id: "github.issue.get", version: "1.0.0" });
export const GITHUB_SIMILAR_ISSUES_TOOL_REF = Object.freeze({ id: "github.issue.similar", version: "1.0.0" });
export const GITHUB_APPLY_TRIAGE_TOOL_REF = Object.freeze({ id: "github.issue.apply_triage", version: "1.0.0" });

const text = (maxLength?: number) => ({ type: "string", ...(maxLength === undefined ? {} : { maxLength }) });
const object = (properties: JsonObject, optional: readonly string[] = []) => ({ type: "object", properties, required: Object.keys(properties).filter((key) => !optional.includes(key)), additionalProperties: false });
const list = (items: JsonObject, maxItems?: number) => ({ type: "array", items, ...(maxItems === undefined ? {} : { maxItems }) });
const REF = { owner: { type: "string", minLength: 1, maxLength: 39 }, repo: { type: "string", minLength: 1, maxLength: 100 }, issueNumber: { type: "integer", minimum: 1 } };
const LABEL = { type: "string", minLength: 1, maxLength: LIMITS.maxLabelChars };

export const TRIAGE_PROPOSAL_SCHEMA = object({
  schemaVersion: { type: "number", enum: [1] },
  kind: { type: "string", enum: ["governed_external_action"] },
  toolRef: object({ id: text(), version: text() }),
  operation: text(),
  target: object({ system: text(), resourceType: text(), resourceId: text() }),
  arguments: object({
    actionType: { type: "string", enum: ["apply_triage"] },
    ...REF,
    issueDigest: { type: "string", pattern: "^[a-f0-9]{64}$" },
    observedAt: text(40),
    previous: object({ priority: { type: ["string", "null"] }, labels: list(text()) }),
    priority: { type: "string", enum: [...TRIAGE_PRIORITIES] },
    labels: list(LABEL, LIMITS.maxLabels),
    commentBody: { type: "string", minLength: 1, maxLength: LIMITS.maxCommentChars },
  }),
  providerIdempotency: { type: "string", enum: ["none"] },
});

export interface GitHubIssuesTools { getIssue: ToolDefinition; similarIssues: ToolDefinition; applyTriage: ToolDefinition }

export function createGitHubIssuesTools({ provider }: { provider: GitHubIssuesProvider }): GitHubIssuesTools {
  return {
    getIssue: defineTool({
      spec: {
        schemaVersion: 1, ...GITHUB_GET_ISSUE_TOOL_REF, name: "Get GitHub issue",
        inputSchema: object(REF),
        outputSchema: object({
          issue: object({ ...REF, title: text(), body: text(), state: text(), author: text(), labels: list(text()), isPullRequest: { type: "boolean" }, contentDigest: text(), observedAt: text() }),
          repositoryLabels: list(text()),
          untrusted: { type: "boolean" },
        }),
        permissionClasses: ["read_only"],
      },
      retrySafety: "safe",
      handler: {
        async execute({ input, signal }) {
          const ref = input as unknown as GitHubIssueRef;
          const issue = await provider.getIssue(ref, { signal });
          if (issue.status === "failed") return failure(issue);
          const labels = await provider.listLabels(ref, { signal });
          if (labels.status === "failed") return failure(labels);
          return { ok: true, output: { issue: issue.value, repositoryLabels: labels.value, untrusted: true } as unknown as JsonValue };
        },
      },
    }),
    similarIssues: defineTool({
      spec: {
        schemaVersion: 1, ...GITHUB_SIMILAR_ISSUES_TOOL_REF, name: "Find similar GitHub issues",
        inputSchema: object({ ...REF, title: text(LIMITS.maxTitleChars) }),
        outputSchema: object({ available: { type: "boolean" }, issues: list(object({ number: { type: "integer" }, title: text(), state: text() })), untrusted: { type: "boolean" } }),
        permissionClasses: ["read_only"],
      },
      retrySafety: "safe",
      handler: {
        async execute({ input, signal }) {
          const { title, ...ref } = input as unknown as GitHubIssueRef & { title: string };
          const found = await provider.searchSimilar(ref, searchWords(title), { signal });
          // A hint for the reviewer, with its own strict rate limit at GitHub. Triage can go on without it, and says so.
          if (found.status === "failed" && found.reason !== "forbidden_repository" && found.reason !== "unauthorized") return { ok: true, output: { available: false, issues: [], untrusted: true } };
          if (found.status === "failed") return failure(found);
          return { ok: true, output: { available: true, issues: found.value, untrusted: true } as unknown as JsonValue };
        },
      },
    }),
    applyTriage: defineTool({
      spec: {
        schemaVersion: 1, ...GITHUB_APPLY_TRIAGE_TOOL_REF, name: "Apply approved GitHub issue triage",
        inputSchema: TRIAGE_PROPOSAL_SCHEMA,
        outputSchema: object({ ...REF, priority: text(), labels: list(text()), commentId: { type: "integer" }, commentUrl: text(), reconciled: { type: "boolean" }, verified: { type: "boolean" } }),
        permissionClasses: ["external_side_effect"],
      },
      idempotency: "execution_id",
      external: { operation: GITHUB_APPLY_TRIAGE_TOOL_REF.id, targetSystem: GITHUB_ISSUES_PROVIDER_CAPABILITIES.targetSystem, providerIdempotency: "none" },
      handler: {
        execute: ({ input, toolExecutionId, signal }) => applyTriage(provider, toolExecutionId, (input as unknown as GovernedExternalActionProposal).arguments as unknown as TriageArguments, { signal }),
        reconcile: ({ input, toolExecutionId, signal }) => reconcileTriage(provider, toolExecutionId, (input as unknown as GovernedExternalActionProposal).arguments as unknown as TriageArguments, { signal }),
      },
    }),
  };
}
