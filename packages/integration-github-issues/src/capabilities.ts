/**
 * What the triage adapter relies on. These are claims about this provider,
 * not generic AAO guarantees. `providerIdempotency` is `"none"`, and a
 * proposal must not carry `providerPreconditions`: AAO reads those as a check
 * that the provider itself enforces, and would then repeat a write by itself.
 */
export const GITHUB_ISSUES_PROVIDER_CAPABILITIES = Object.freeze({
  providerId: "github-issues",
  targetSystem: "github",
  apiFamily: "rest.2022-11-28",
  resourceVersions: "none" as const,
  optimisticConcurrency: "none" as const,
  conditionalWrites: "none" as const,
  providerIdempotency: "none" as const,
  operationStatusLookup: "comment_marker" as const,
  readBackVerification: "supported" as const,
  notes: Object.freeze([
    "Adding a label that is already there, or removing one that is not, changes nothing. Both can be repeated.",
    "A comment can be posted twice. After an unclear answer only its marker proves that it arrived.",
    "A missing marker does not prove that the comment will not arrive later.",
    "The check that the issue is unchanged is a read before the write, so a change in between is not noticed.",
    "A 429, or a 403 with rate limit headers or a rate limit message, was refused before it changed anything.",
  ]),
});
