/**
 * Removes credentials and personal contact data from what a correction case
 * holds (ADR-053). It works on known forms, so it lowers the risk and does
 * not end it: a person still reads every case before it is committed.
 */
export type Redactions = Record<string, number>;

const SENSITIVE_KEY = /secret|password|passwd|token|api[-_]?key|authorization|credential|cookie|session[-_]?id|private[-_]?key/i;
/** What an earlier step already replaced. */
export const REDACTED = /\[redacted/i;

/** From the widest form to the narrowest. A replacement never matches again. */
const PATTERNS: readonly (readonly [kind: string, pattern: RegExp])[] = [
  ["private-key", /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g],
  ["header", /(?<=\b(?:proxy-authorization|authorization|set-cookie|cookie|x-api-key|x-auth-token|x-csrf-token)["']?[ \t]{0,8}[:=][ \t]{0,8})(?!["']?\[redacted)[^\r\n]+/gi],
  ["url-credentials", /(?<=\b[a-z][a-z0-9+.-]{1,20}:\/\/)(?!\[redacted)[^\s/@:]{0,256}:[^\s/@]{1,256}(?=@)/gi],
  ["webhook", /https:\/\/hooks\.slack\.com\/[^\s"'<>)]+/gi],
  ["jwt", /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*)?/g],
  ["token", /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|xox[a-z]-[A-Za-z0-9-]{8,}|(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|aaok\.[A-Za-z0-9._-]{8,})/g],
  ["bearer", /(?<=\bbearer[ \t]{1,8})(?!\[redacted)[A-Za-z0-9._~+/=-]{8,}/gi],
  ["basic", /(?<=\b(?:[Bb]asic|BASIC)[ \t]{1,8})(?!\[redacted)(?=[A-Za-z0-9+/]*[0-9A-Z+/=])[A-Za-z0-9+/]{12,}={0,2}/g],
  ["assignment", /(?<=\b[\w-]{0,40}(?:password|passwd|secret|token|api[_-]?key|credential|session[_-]?id)[\w-]{0,20}["']?[ \t]{0,4}[:=][ \t]{0,4}["']?)(?!["']?\[redacted)[^\s"',;&<>]{4,}/gi],
  ["email", /\b[A-Z0-9._%+-]{1,64}@[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){1,8}\b/gi],
];

export interface Redactor {
  text(value: string): string;
  /** Any JSON value. Keys that name a credential lose their value whatever it looks like. */
  json(value: unknown): unknown;
  readonly counts: Redactions;
}

/** `exact` holds strings that must never leave: credentials of this process, and the people of the Run. */
export function createRedactor(exact: readonly (readonly [kind: string, value: string])[] = []): Redactor {
  const counts: Redactions = {};
  const mark = (kind: string) => { counts[kind] = (counts[kind] ?? 0) + 1; return `[redacted:${kind}]`; };
  const known = [...exact].filter(([, value]) => value.length >= 3).sort((left, right) => right[1].length - left[1].length);
  const text = (value: string): string => {
    let result = value;
    for (const [kind, secret] of known) result = result.split(secret).reduce((left, right) => `${left}${mark(kind)}${right}`);
    for (const [kind, pattern] of PATTERNS) result = result.replace(pattern, () => mark(kind));
    return result;
  };
  const json = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(json);
    if (value === null || typeof value !== "object") return value;
    // A key is text too: a file that a model wrote can hold anything as a key.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), SENSITIVE_KEY.test(key) && item !== null && typeof item !== "boolean" && !(typeof item === "string" && REDACTED.test(item)) ? mark("field") : json(item)]));
  };
  return { text, json, counts };
}

/** The credentials that this process holds, by the names that people give them. */
export function environmentSecrets(env: Readonly<Record<string, string | undefined>>): (readonly [string, string])[] {
  return Object.entries(env).flatMap(([name, value]) => value && value.length >= 8 && /key|token|secret|password|credential|database_url|webhook_url/i.test(name) ? [["credential", value] as const] : []);
}
