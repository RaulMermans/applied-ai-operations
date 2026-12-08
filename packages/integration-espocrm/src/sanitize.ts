import { ESPOCRM_LIMITS } from "./limits.js";

/** CRM text is untrusted data, never instructions. Strip control characters and bound length. */
export function sanitizeCrmText(value: unknown, max: number = ESPOCRM_LIMITS.maxTextChars): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex -- strip C0 controls from untrusted CRM text
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ").slice(0, max);
}

export function asOptionalString(value: unknown): string {
  return sanitizeCrmText(value, ESPOCRM_LIMITS.maxNameChars);
}

export function asVersionNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}
