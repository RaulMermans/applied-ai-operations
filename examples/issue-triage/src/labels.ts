/** The labels a proposal may use. The Workflow's edit policy lists the same ones, and a test compares both. */
export const TRIAGE_LABELS = Object.freeze(["bug", "documentation", "enhancement", "question", "needs-info", "security"] as const);
export const MAX_TRIAGE_LABELS = 4;
