# AAO Local V1 — known limitations

Local V1 is a **source-distributable release candidate**. This document is the inventory of what is implemented, what is verified, and what must not be claimed.

This is the historical **Local V1 source** boundary. Sprint 31 separately stages a [local SDK release candidate](sdk-distribution.md) with rewritten package dependencies and an independent npm consumer. Neither phase publishes to npm.

For the Sprint 32 candidate, see the [project-host ADR](../decisions/ADR-038-project-host-and-execution-cli.md) and [dependency security review](sprint-32-security.md). The CLI's trusted host is not sandboxed; Approval waits cannot continue across processes; the generated identity and provider are demonstrations; external side effects remain unsupported; installed-closure advisories block publication pending remediation or a supported risk decision.

Sprint 32B adds deterministic collection and source-size bounds plus a shared `isJsonSafe` walk before several untrusted schema parses (workflow source, eval datasets, company manifests, MCP wire JSON, inspection evidence, project manifests, execution history). Those bounds do not close the Zod advisory: they do not cover every Zod entry point, and they do not protect a compromised trusted host. Canonical schemas remain on Zod 3.25.76. A narrow Zod 4 `globalThis` exception is proposed, not accepted ([ADR-040](../decisions/ADR-040-proposed-zod-isolation-exception.md)).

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

- Framework Approval records are **in memory**. An Approval-waiting Run cannot be successfully resumed after a full process restart of a `createAAO()` app; continuation fails closed (`INVALID_APPROVAL_CONTEXT`).
- `@aao/durability` can persist Approvals when the host uses the file store as the Approval repository. The flagship Operational Request **proof** uses in-memory Approvals and does not claim full restart-resumable human Approval.
- Local draft idempotency is not exactly-once execution of external systems. External side-effect permission classes fail closed.

## Tools, MCP, models

- Executable permission classes: `read_only` and `write_draft`. `external_side_effect`, `destructive`, and `sensitive_data` fail closed.
- MCP is stdio only. Remote MCP metadata grants no authority. The host is responsible for what executable it launches; there is no sandbox for arbitrary MCP binaries.
- Model adapters in the proofs and benchmarks are deterministic fakes. Those numbers are not OpenAI, Anthropic, or GPU inference latency.

## Control Center

- Local, GET-only, unauthenticated, loopback-restricted.
- Default views are demo fixtures. `NOT_VERIFIED` pack compatibility means trusted registration evidence was not supplied, not that the Runtime is broken.
- No authenticated remote operator access.

## Security claims that are out of scope

Local V1 does **not** guarantee:

- protection against a compromised trusted host;
- authenticated remote Control Center access;
- adversarial distributed multitenancy;
- arbitrary MCP executable sandboxing;
- full restart-resumable human Approval on the Framework / proof path;
- exactly-once external effects;
- general external side-effect execution;
- identity federation;
- long-term Agent memory;
- unrestricted autonomous Tool use.

## Performance

Benchmark numbers are descriptive measurements of one machine. They are not CI pass/fail thresholds and not a capacity plan.
