export const SECURITY_VERDICTS: Readonly<{ PASS: "SDK_SECURITY_PASS"; BLOCKED: "SDK_SECURITY_BLOCKED"; NOT_VERIFIED: "SDK_SECURITY_NOT_VERIFIED" }>;
export function decideSecurity(report: unknown, sdk: unknown, now?: number): "SDK_SECURITY_PASS" | "SDK_SECURITY_BLOCKED" | "SDK_SECURITY_NOT_VERIFIED";
export function uniqueAdvisories(tool: string, audit: unknown): Array<{ id: string; package: string; severity: string; title: string; status: string }>;
