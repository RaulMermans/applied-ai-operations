# AAO Local V1 — known limitations

Local V1 is a **source-distributable release candidate**. This document is the inventory of what is implemented, what is verified, and what must not be claimed.

This is the historical **Local V1 source** boundary. Sprint 31 separately stages a [local SDK release candidate](sdk-distribution.md) with rewritten package dependencies and an independent npm consumer. Neither phase publishes to npm.

For the Sprint 32 candidate, see the [project-host ADR](../decisions/ADR-038-project-host-and-execution-cli.md) and [dependency security review](sprint-32-security.md). Sprint 33 adds optional Framework durability ([ADR-041](../decisions/ADR-041-framework-durability-composition.md)); in-memory execution remains the default. Sprint 34 adds host-gated governed external execution ([ADR-042](../decisions/ADR-042-governed-external-execution.md)) against a local reference HTTP service. Sprint 35 adds an EspoCRM adapter ([ADR-043](../decisions/ADR-043-espocrm-qualification-integration.md)); live mutation requires an authorized disposable instance and was not verified here. The CLI's trusted host is not sandboxed; the generated identity and provider are demonstrations; publication remains unauthorized.

Sprint 32B adds deterministic collection and source-size bounds plus a shared `isJsonSafe` walk before several untrusted schema parses (workflow source, eval datasets, company manifests, MCP wire JSON, inspection evidence, project manifests, execution history). Those bounds do not cover every Zod entry point and do not protect a compromised trusted host. After [ADR-040](../decisions/ADR-040-proposed-zod-isolation-exception.md), canonical schemas use patched Zod 4.6.7 with a narrow `globalThis` exception for `__zod_globalConfig` and `__zod_globalRegistry`.

## Distribution

- The repository is the supported distribution. Packages remain `private: true` at version `0.0.0` with `workspace:*` internal dependencies.
- Packages are **not published to npm**.
- Pack inventory is a regression gate: every inspected tarball must match an explicit `files` allowlist, include LICENSE/README/package.json, and pass bounded scans for high-confidence secrets (private-key blocks, known credential filenames, access-token patterns, `.env`/private config). That scan is **not** a guarantee that every secret or sensitive business value is detected.
- A packed `@aao/framework` tarball does not resolve on its own: unpublished workspace packages are not rewritten to registry versions.
- There is no GitHub Release, container image, or hosted SaaS.

## Identity and Framework vs company host

- `createAAO({ principalForRun })` trusts the host function. A caller-controlled Run ID is not identity.
- Sprint 29 `createCompanyAAO({ trustedIdentity })` is stronger (attested actors, immutable Run binding, original-requester continuation). It does **not** wrap every `createAAO()` application.

## Approval and durability

- Approval-waiting Runs are **in memory** unless `createAAO({ durability: { store } })` is set. Without a store, a waiting Run cannot continue after process exit.
- With the local file store, Runs and Approvals survive process termination. Resume revalidates plan fingerprint, original requester, host capability fingerprint, current Governance, and the Approval subject fingerprint. A live second writer is `DURABILITY_CONCURRENT_WRITER`. There is no exactly-once claim and no multi-host coordination.
- The flagship Operational Request **proof** still uses in-memory Approvals. The Sprint 33 durable account-update example is the cross-process proof.
- Local draft idempotency is not exactly-once execution of external systems. `external_side_effect` requires explicit host admission and a bound Approval; unknown provider outcomes are not retried. `destructive` and `sensitive_data` fail closed.

## Tools, MCP, models

- Executable permission classes: `read_only`, `write_draft`, and host-gated `external_side_effect`. `destructive` and `sensitive_data` fail closed.
- MCP is stdio only. Remote MCP metadata grants no authority. The host is responsible for what executable it launches; there is no sandbox for arbitrary MCP binaries.
- Model adapters in the proofs and benchmarks are deterministic fakes. Those numbers are not OpenAI, Anthropic, or GPU inference latency.

## Control Center and Studio

- The server-rendered Control Center was removed in Sprint 40 ([ADR-046](../decisions/ADR-046-studio-is-the-only-operator-ui.md)); its URLs redirect to Studio. The inspection JSON API is GET/HEAD-only and loopback-restricted: unauthenticated with `--demo`, behind a Studio session with `--project`.
- Studio mutations use host-attested requester/reviewer tokens, exact Origin, and CSRF. A local bootstrap token is not enterprise SSO.
- Default views are demo fixtures. `NOT_VERIFIED` pack compatibility means trusted registration evidence was not supplied, not that the Runtime is broken.
- Studio Integration Hub does not infer connectivity from environment variables. There is no generic connector ping.
- Evaluation Lab cannot promote baselines or grant execution authority.
- Studio is not in the packed Framework SDK (`AAO_STUDIO_UNAVAILABLE` on SDK-only installs). Optional `@aao/control-plane` and `@aao/studio` tarballs are a separate archive set (`0.1.0-alpha.9`).
- No authenticated remote operator access.

## Security claims that are out of scope

Local V1 does **not** guarantee:

- protection against a compromised trusted host;
- authenticated remote Control Center access;
- adversarial distributed multitenancy;
- arbitrary MCP executable sandboxing;
- full restart-resumable human Approval on the Framework / proof path;
- exactly-once external effects;
- general ungoverned external side-effect execution; production CRM/ERP providers (Sprint 34 proves a local reference HTTP account service only);
- identity federation;
- long-term Agent memory;
- unrestricted autonomous Tool use.

## Performance

Benchmark numbers are descriptive measurements of one machine. They are not CI pass/fail thresholds and not a capacity plan.
