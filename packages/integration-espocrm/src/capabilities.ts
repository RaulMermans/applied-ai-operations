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
  conditionalWrites: "versionNumber" as const,
  providerIdempotency: "none" as const,
  operationStatusLookup: "none" as const,
  readBackVerification: "supported" as const,
  notes: Object.freeze([
    "Account updates are PUT /api/v1/Account/{id} with a JSON body of changed attributes.",
    "EspoCRM records versionNumber on entities. Sending a stale versionNumber may yield HTTP 409; this is not If-Match and is not atomic with an earlier GET.",
    "EspoCRM does not document provider-native idempotency keys or operation-status lookup for Account updates.",
    "A timeout after PUT is unknown: the adapter must not repeat the mutation automatically.",
    "If the record already matches the approved fields on read-back, the adapter may confirm without a second PUT (reconcile of the same logical operation).",
  ]),
});
