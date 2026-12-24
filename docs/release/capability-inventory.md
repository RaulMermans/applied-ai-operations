# Local V1 capability inventory

This inventory describes the source-distributed Local V1 baseline. The separate [Sprint 31 SDK distribution](sdk-distribution.md) packages the same governed runtime for independent local consumption; publication and live providers remain unverified.

Sprint 38 completes optional AAO Studio (Integration Hub, Capability Library, Evaluation Lab, operational explorer) on the existing control plane. Live EspoCRM and live model inference remain unverified without authorized credentials. Destructive and sensitive-data classes remain deferred. Publication remains unauthorized.

Classifications:

- `IMPLEMENTED_AND_VERIFIED` — code exists and a test, proof, or smoke exercises it.
- `IMPLEMENTED_WITH_LIMITATIONS` — code exists; documented limits apply.
- `DEMONSTRATION_ONLY` — fixtures/demo, not an operational deployment.
- `NOT_SUPPORTED` — refused or out of scope.

| Area | Classification | Release answer |
| --- | --- | --- |
| Workflow Runtime | IMPLEMENTED_AND_VERIFIED | Sequential graphs; node kinds `tool`, `approval`, `model`, `agent`, `deterministic`, `final_output`. `evaluator` refused at Framework preparation. Conditional routing DSL is not a product feature. |
| Model Runtime | IMPLEMENTED_WITH_LIMITATIONS | Native + Vercel AI SDK adapters, structured output, cancellation forwarding. Proofs use scripted adapters unless a host injects Ollama. Live provider inference is unverified in the Sprint 35 agent environment. |
| Tool Runtime | IMPLEMENTED_AND_VERIFIED | `read_only` and `write_draft` execute. `external_side_effect` executes only with trusted-host admission, durability, and a bound Approval. Other permission classes fail closed. Authorization before handler. |
| MCP | IMPLEMENTED_WITH_LIMITATIONS | stdio sessions, host-owned bindings, metadata is not authority. No HTTP/OAuth MCP. No executable sandbox. |
| Governance | IMPLEMENTED_AND_VERIFIED | Host-attested actors, roles, deny policies. Authorization decisions are AAO's `authorize()` / `resolveAuthority`, never the model. |
| Approval | IMPLEMENTED_WITH_LIMITATIONS | Exact-request fingerprint, separation of duties, continuation ownership. Default Framework Approvals are in-memory; `createAAO({ durability })` persists them through the canonical repository. |
| Durability | IMPLEMENTED_WITH_LIMITATIONS | Filesystem checkpoints, exclusive local directory writer lock, recovery-safe replay for trusted operations, corrupt checkpoint refusal, external-action journal. Public via Framework store factory. Not exactly-once external IO. |
| Observability | IMPLEMENTED_AND_VERIFIED | Trace, derived Metrics, hash-chained Audit. Metadata only. Audit failure does not grant authority. |
| Evaluation | IMPLEMENTED_AND_VERIFIED | Deterministic graders, Foundation CI gate, adapter conformance. No model-judge merge gate. |
| Company configuration | IMPLEMENTED_AND_VERIFIED | `CompanyManifestV1` preflight; Northstar Commerce and Arbor Consulting run the same three workflows. Process-local isolation, not distributed multitenancy. |
| Capability Packs | IMPLEMENTED_AND_VERIFIED | Three packs, compatibility against trusted registration snapshots. Default Control Center view is `NOT_VERIFIED` without that evidence. |
| Control Center | IMPLEMENTED_WITH_LIMITATIONS | Read-only CLI and API, loopback, GET-only; the browser UI is Studio (ADR-046). Demo provenance by default. |
| AAO Studio | IMPLEMENTED_WITH_LIMITATIONS | Optional React shell, host-attested viewer/requester/reviewer sessions, Integration Hub, Capability Library, Evaluation Lab, Workflow Explorer, Run Inspector, Approval resolve, Audit, Project settings. Mutations delegate to the Framework API. Not in the SDK closure. Not SSO. Live providers NOT_VERIFIED. Independent install remains Sprint 39. |
| Security | IMPLEMENTED_WITH_LIMITATIONS | Adversarial suite in `examples/security-hardening` (Sprint 29/29C), enforced in `pnpm test`, `pnpm proof:security-hardening`, and Local V1 release verification. Canonical Zod is 4.6.7 under [ADR-040](../decisions/ADR-040-proposed-zod-isolation-exception.md). Publication still requires a current `pnpm release:verify:security` pass. |
| Distribution | IMPLEMENTED_WITH_LIMITATIONS | Source checkout + pnpm. Packed tarballs inspected, not published. Standalone npm install of one package is `NOT_SUPPORTED`. |
