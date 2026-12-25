/** GitHub asks for at least a minute after a secondary limit that names no time. */
const DEFAULT_WAIT_MS = 60_000;

const at = (value: string | null) => {
  const parsed = value === null ? Number.NaN : Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
};

/**
 * How long GitHub asks to wait, or `undefined` if the answer is no rate
 * limit. A 403 is one only if its headers or message say so. The server's own
 * clock counts, because `x-ratelimit-reset` is a point in time.
 */
export function rateLimitWaitMs(status: number, headers: Headers, message: string, now: number): number | undefined {
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const retryAfter = headers.get("retry-after");
  if (status !== 429 && !(status === 403 && (exhausted || retryAfter !== null || /rate limit/i.test(message)))) return undefined;
  const clock = at(headers.get("date")) ?? now;
  if (retryAfter !== null) {
    if (/^\d{1,9}$/.test(retryAfter.trim())) return Number(retryAfter) * 1_000;
    const date = at(retryAfter);
    if (date !== undefined) return Math.max(0, date - clock);
  }
  const reset = headers.get("x-ratelimit-reset");
  if (exhausted && reset !== null && /^\d{1,12}$/.test(reset)) return Math.max(0, Number(reset) * 1_000 - clock) + 1_000;
  return DEFAULT_WAIT_MS;
}
