export const REPORT_SUITE: string;
export const DECISIONS: { READY: string; BLOCKED: string; NOT_VERIFIED: string };
export function assertReportIdentity(report: unknown, source: { sourceCommit: string; worktreeClean: boolean }): unknown;
export function assertCurrentSdkReport(report: unknown, root?: string): unknown;
export function runVerify(options?: { root?: string }): Promise<unknown>;
