import { describe, expect, it } from "vitest";
import { rateLimitWaitMs } from "../src/rate-limit.js";

const NOW = Date.parse("2026-01-01T00:00:00Z");
const wait = (status: number, headers: Record<string, string> = {}, message = "") => rateLimitWaitMs(status, new Headers(headers), message, NOW);

describe("rate limit answers", () => {
  it.each([
    ["Retry-After in seconds", 429, { "retry-after": "30" }, "", 30_000],
    ["Retry-After as a date, by the server's clock", 429, { "retry-after": "Thu, 01 Jan 2026 00:10:20 GMT", date: "Thu, 01 Jan 2026 00:10:00 GMT" }, "", 20_000],
    ["a date that has passed", 429, { "retry-after": "Wed, 31 Dec 2025 00:00:00 GMT" }, "", 0],
    ["403 with an exhausted limit", 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW / 1000 + 90) }, "", 91_000],
    ["the reset time by the server's clock", 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW / 1000 + 90), date: "Thu, 01 Jan 2026 00:01:00 GMT" }, "", 31_000],
    ["403 that only says so in its message", 403, {}, "You have exceeded a secondary rate limit.", 60_000],
    ["429 without any time", 429, {}, "", 60_000],
    ["a value that is no time", 429, { "retry-after": "soon" }, "", 60_000],
  ])("%s", (_name, status, headers, message, expected) => expect(wait(status, headers as Record<string, string>, message)).toBe(expected));

  it("does not call another refusal a rate limit", () => {
    expect(wait(403, { "x-ratelimit-remaining": "4999" }, "Resource not accessible by personal access token")).toBeUndefined();
    expect(wait(401, { "retry-after": "5" })).toBeUndefined();
    expect(wait(503, { "retry-after": "5" })).toBeUndefined();
  });
});
