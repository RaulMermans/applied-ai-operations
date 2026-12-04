export const STUDIO_SECURITY_VERDICTS: Readonly<{
  PASS: "AAO_STUDIO_SECURITY_PASS";
  BLOCKED: "AAO_STUDIO_SECURITY_BLOCKED";
  NOT_VERIFIED: "AAO_STUDIO_SECURITY_NOT_VERIFIED";
}>;
export type StudioSecurityVerdict = typeof STUDIO_SECURITY_VERDICTS[keyof typeof STUDIO_SECURITY_VERDICTS];
export function decideStudioSecurity(report: unknown, expected: unknown, now?: number): StudioSecurityVerdict;
export function runStudioSecurity(): Promise<unknown>;
