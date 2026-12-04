# `@aao/integration-espocrm`

Optional Integration Fabric package: EspoCRM account qualification as normal AAO Tools. It is **not** part of the `@aao/framework` SDK closure. Framework consumers do not take EspoCRM dependencies unless they install this package.

The host supplies credentials and a narrow `EspoCrmProvider`. The model never receives endpoints, API keys, or a generic HTTP Tool.

Documented provider guarantees live in `ESPOCRM_PROVIDER_CAPABILITIES`. Idempotency is `none`.
