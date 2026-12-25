import { defineCaseWorkspace, type DeterministicExecutor, GovernedExternalActionProposal, JsonObject, JsonValue } from "@aao/framework";
import { GITHUB_APPLY_TRIAGE_TOOL_REF, GITHUB_ISSUES_LIMITS, GITHUB_ISSUES_PROVIDER_CAPABILITIES, TRIAGE_PRIORITIES, issueResourceId, priorityLabel, sanitizeIssueText, type GitHubIssue, type GitHubSimilarIssue, type TriageArguments } from "@aao/integration-github-issues";
import { MAX_TRIAGE_LABELS, TRIAGE_LABELS } from "./labels.js";
import { buildTriageRequest } from "./model-request.js";

/** What the reviewer reads. Only the approved `proposal` can reach GitHub. */
export const caseFiles = defineCaseWorkspace({ artifacts: ["brief.md", "findings.json", "proposed-triage.json"] });

const asObject = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const outputOf = (value: unknown) => asObject(asObject(value).output);
const priorityOf = (labels: readonly string[]) => TRIAGE_PRIORITIES.find((item) => labels.includes(priorityLabel(item))) ?? null;

/** Issue text is untrusted. Every line is quoted, so it cannot pass as a heading or a finding of AAO. */
const quote = (text: string) => (text.trim() === "" ? "> (empty)" : text.split("\n").map((line) => `> ${line}`).join("\n"));
function renderBrief(issue: GitHubIssue, similar: { available: boolean; issues: readonly GitHubSimilarIssue[] }): string {
  const found = similar.issues.map((item) => `- #${item.number} (${item.state}): ${item.title}`);
  return [
    `# Issue #${issue.issueNumber}: ${issue.title.replace(/\s+/g, " ")}`, "",
    `- Repository: ${issue.owner}/${issue.repo}`,
    `- Reporter: ${issue.author || "unknown"}`,
    `- Labels now: ${issue.labels.join(", ") || "none"}`,
    `- Read at: ${issue.observedAt}`, "",
    "## Issue text (untrusted)", "", quote(issue.body), "",
    "## Issues with a similar title (untrusted)", "",
    ...(found.length > 0 ? found : [similar.available ? "- none found" : "- the search was not available"]), "",
  ].join("\n");
}

/** A name in code marks notifies nobody. The model must not decide whom GitHub writes to. */
const withoutMentions = (text: string) => text.replace(/(?<![\w`/])@([A-Za-z0-9][\w-]*(?:\/[\w-]+)?)/g, "`@$1`");
function commentFrom(value: unknown): string | undefined {
  if (typeof value !== "string" || value.includes("<!--")) return undefined;
  const text = withoutMentions(sanitizeIssueText(value, value.length).trim());
  return text.length > 0 && text.length <= GITHUB_ISSUES_LIMITS.maxCommentChars ? text : undefined;
}

export const triageExecutors: readonly DeterministicExecutor[] = [
  {
    id: "triage.intake", version: "1.0.0",
    async execute({ state }) {
      const { owner, repo, issueNumber } = asObject(state.values.request);
      if (typeof owner !== "string" || typeof repo !== "string" || !Number.isSafeInteger(issueNumber) || (issueNumber as number) < 1) return { ok: false, code: "INVALID_REQUEST" };
      return { ok: true, statePatch: { issueLookup: { owner, repo, issueNumber: issueNumber as number } } };
    },
  },
  {
    id: "triage.build_search", version: "1.0.0",
    async execute({ state }) {
      const issue = asObject(outputOf(state.values.issueResult).issue) as unknown as GitHubIssue;
      if (issue.isPullRequest) return { ok: false, code: "ISSUE_IS_PULL_REQUEST" };
      if (issue.state !== "open") return { ok: false, code: "ISSUE_NOT_OPEN" };
      return { ok: true, statePatch: { similarLookup: { ...(state.values.issueLookup as JsonObject), title: issue.title } } };
    },
  },
  {
    id: "triage.build_model_request", version: "1.0.0",
    async execute({ state, runId }) {
      const issue = asObject(outputOf(state.values.issueResult).issue) as unknown as GitHubIssue;
      const similar = outputOf(state.values.similarResult) as unknown as { available: boolean; issues: GitHubSimilarIssue[] };
      const workspace = caseFiles.write({ runId, values: state.values }, { "brief.md": renderBrief(issue, similar) });
      if (!workspace.ok) return workspace;
      const payload = { title: issue.title, body: issue.body, labels: [...issue.labels], similar: similar.issues, untrusted: true };
      return { ok: true, statePatch: { ...workspace.value, modelRequest: buildTriageRequest(runId, payload as unknown as JsonObject) } };
    },
  },
  {
    id: "triage.validate", version: "1.0.0",
    async execute({ state, runId }) {
      const read = outputOf(state.values.issueResult);
      const issue = asObject(read.issue) as unknown as GitHubIssue;
      const known = read.repositoryLabels as string[];
      const similar = outputOf(state.values.similarResult) as unknown as { available: boolean; issues: GitHubSimilarIssue[] };
      const draft = outputOf(state.values.modelResult);
      if (Object.keys(draft).some((key) => !["priority", "labels", "rationale", "commentBody"].includes(key))) return { ok: false, code: "UNAUTHORIZED_ACTION" };
      const priority = TRIAGE_PRIORITIES.find((item) => item === draft.priority);
      const commentBody = commentFrom(draft.commentBody);
      const drafted = Array.isArray(draft.labels) ? [...new Set(draft.labels)] : undefined;
      if (!priority || !commentBody || !drafted || drafted.length > MAX_TRIAGE_LABELS || !drafted.every((label) => (TRIAGE_LABELS as readonly unknown[]).includes(label))) return { ok: false, code: "INVALID_MODEL_OUTPUT" };
      // Better now than after someone approved it.
      if (TRIAGE_PRIORITIES.some((item) => !known.includes(priorityLabel(item)))) return { ok: false, code: "PRIORITY_LABELS_MISSING" };
      const labels = (drafted as string[]).filter((label) => known.includes(label));

      const args: TriageArguments = {
        actionType: "apply_triage", owner: issue.owner, repo: issue.repo, issueNumber: issue.issueNumber,
        issueDigest: issue.contentDigest, observedAt: issue.observedAt,
        previous: { priority: priorityOf(issue.labels), labels: issue.labels.filter((label) => (TRIAGE_LABELS as readonly string[]).includes(label)) },
        priority, labels, commentBody,
      };
      const proposal: GovernedExternalActionProposal = {
        schemaVersion: 1, kind: "governed_external_action",
        toolRef: { id: GITHUB_APPLY_TRIAGE_TOOL_REF.id, version: GITHUB_APPLY_TRIAGE_TOOL_REF.version },
        operation: GITHUB_APPLY_TRIAGE_TOOL_REF.id,
        target: { system: GITHUB_ISSUES_PROVIDER_CAPABILITIES.targetSystem, resourceType: "issue", resourceId: issueResourceId(issue) },
        arguments: args as unknown as JsonObject,
        providerIdempotency: "none",
      };
      const findings = {
        priority, labels, rationale: sanitizeIssueText(draft.rationale, 2_000),
        labelsNotInRepository: (drafted as string[]).filter((label) => !known.includes(label)),
        similarIssues: similar.issues.map((item) => item.number), similarSearchAvailable: similar.available,
        basedOn: ["brief.md"],
      };
      const workspace = caseFiles.write({ runId, values: state.values }, { "findings.json": JSON.stringify(findings, null, 2), "proposed-triage.json": JSON.stringify(proposal, null, 2) });
      if (!workspace.ok) return workspace;
      return { ok: true, statePatch: { ...workspace.value, proposal: proposal as unknown as JsonValue } };
    },
  },
];
