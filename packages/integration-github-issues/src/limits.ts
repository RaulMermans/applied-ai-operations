export const GITHUB_ISSUES_LIMITS = Object.freeze({
  maxTitleChars: 256,
  maxBodyChars: 6_000,
  maxCommentChars: 4_000,
  maxLabels: 16,
  maxLabelChars: 50,
  maxRepositoryLabels: 300,
  maxSimilar: 5,
  /** Pages of 100 comments that are searched for a marker, counted from when the issue was read. */
  maxCommentPages: 10,
});
export const TRIAGE_PRIORITIES = Object.freeze(["p0", "p1", "p2", "p3"] as const);
export type TriagePriority = (typeof TRIAGE_PRIORITIES)[number];
/** The label that stands for a priority, for example `priority:p1`. */
export const priorityLabel = (priority: string) => `priority:${priority}`;
