# ADR-043: Real-provider EspoCRM qualification integration

Status: accepted

## Context

Sprint 34 proved approval-bound HTTP mutation against a reference test service. Sprint 35 needs a reusable integration with a real CRM product while keeping AAO Core provider-neutral. EspoCRM is self-hostable, has a documented REST API, and can be populated with synthetic Account records.

## Decision

- Add optional `@aao/integration-espocrm` outside the Framework SDK closure. Framework consumers do not take EspoCRM dependencies unless they install this package.
- Expose three Tools only: `espocrm.account.get`, `espocrm.account.qualification_evidence` (`read_only`), and `espocrm.account.apply_qualification` (`external_side_effect`). There is no generic HTTP Tool and no model-visible endpoint choice.
- The host injects `EspoCrmProvider` (HTTP or fixture). Credentials stay in the host. Provider responses are untrusted data.
- Advertise `providerIdempotency: "none"`. EspoCRM returns HTTP 409 when the `X-Version-Number` request header is stale. A `versionNumber` in the body is ignored (corrected in Sprint 42 after a check against EspoCRM 10.1.10). It does not document native idempotency keys or operation-status lookup. A preliminary GET is not an atomic compare-and-swap.
- Bind Approvals to one logical Tool operation (`toolExecutionId`). Identical proposals on a different Tool node cannot consume the same Approval.
- Confirm external outcomes only with explicit handler evidence (`verified: true`). Do not fabricate `{ verified: true }`. Failed confirmation journal writes fail closed as unresolved and are not retried automatically.

## Consequences

- SDK identity advances to `0.1.0-alpha.8` because Tool Runtime confirmation and Approval-consumption semantics changed.
- Live EspoCRM and live model inference require authorized credentials and a disposable instance. Their absence does not invalidate the offline governed workflow.
- Studio reads existing inspection contracts; this sprint does not implement Studio.

## Alternatives rejected

- Shipping EspoCRM inside `@aao/framework`.
- Claiming provider idempotency because the Sprint 34 reference service had it.
- A multi-agent CRM operator.
