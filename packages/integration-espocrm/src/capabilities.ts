/**
 * Observed EspoCRM REST behaviour for the qualification adapter.
 * These are claims about this provider, not generic AAO guarantees.
 * `providerIdempotency` stays `"none"` until EspoCRM itself accepts an
 * idempotency key; a preliminary GET does not eliminate concurrent writes.
 */
export const ESPOCRM_PROVIDER_CAPABILITIES = Object.freeze({
  providerId: "espocrm",
  targetSystem: "espocrm",
  apiFamily: "rest.v1",
  resourceVersions: "supported" as const,
  optimisticConcurrency: "limited" as const,
  conditionalWrites: "X-Version-Number" as const,
  providerIdempotency: "none" as const,
  operationStatusLookup: "none" as const,
  readBackVerification: "supported" as const,
  notes: Object.freeze([
    "Account updates are PUT /api/v1/Account/{id} with a JSON body of changed attributes.",
    "EspoCRM records versionNumber on entities. A stale X-Version-Number request header yields HTTP 409. A versionNumber in the JSON body is ignored (observed on EspoCRM 10.1.10).",
    "EspoCRM does not document provider-native idempotency keys or operation-status lookup for Account updates.",
    "A timeout, network error, or HTTP 5xx after PUT is unknown: the adapter must not repeat the mutation automatically.",
    "A failed read never changed the record. It is unavailable, not unknown.",
    "If the record already matches the approved fields on read-back, the adapter may confirm without a second PUT (reconcile of the same logical operation).",
  ]),
});
