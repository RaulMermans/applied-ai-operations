/** Issue text is untrusted data, never instructions. Removes control and text-direction characters, and bounds the length. */
export function sanitizeIssueText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}|\p{Cs}|[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "").slice(0, max);
}

/** Search words from an untrusted title. Only letters and digits remain, so a title cannot add a search qualifier. */
export function searchWords(title: string): string[] {
  const words = title.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  return [...new Set(words)].slice(0, 6);
}
