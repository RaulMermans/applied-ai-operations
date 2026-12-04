# AAO Studio

Studio is the optional visual operating environment for the existing AAO runtime. It is not an execution engine, chatbot, or workflow editor.

```text
Studio frontend (apps/studio)
        |
Authenticated operator session (viewer | requester | reviewer)
        |
Validated operational request
        |
Trusted project host (process configuration)
        |
Canonical Framework API
        |
Runtime / Governance / Approval / Durability
```

## Startup

```bash
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
# Demonstration fixtures (inspection only)
pnpm aao studio --demo
# Trusted local project
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```

Open `http://127.0.0.1:4000/studio`. Paste a process-issued token from stdout:

| Variable | Identity | Authority |
| --- | --- | --- |
| `AAO_STUDIO_OPERATOR_TOKEN` | `local.studio.viewer` | inspect only, one-time |
| `AAO_STUDIO_REQUESTER_TOKEN` | host `host.entry` principal | start / resume / cancel |
| `AAO_STUDIO_REVIEWER_TOKEN` | host `reviewEntry` principal | resolve Approvals |

Tokens never go in the URL, `localStorage`, or committed files. An SDK-only install prints `AAO_STUDIO_UNAVAILABLE`. Optional packed `@aao/control-plane` and `@aao/studio` (`0.1.0-alpha.9`) provide an install path outside the monorepo. See [Studio installation](../release/studio-installation.md).

## Surfaces

| Route | Sprint 38 |
| --- | --- |
| Overview | Metrics, recent Runs, unresolved external-action counts |
| Workflow explorer | Compiled graph (longest-path ranks, orthogonal edges, Architecture/Execution/Governance modes), auto-fit, start Run |
| Run inspector | Execution graph overlay, attempt timeline, context, external actions |
| Approvals | Business change first, before/after, collapsible proposal JSON |
| Audit | Authoritative records when the project audit store exists |
| Integration Hub | Catalog vs declaration vs host-plan registration; connectivity stays `NOT_VERIFIED` without a probe |
| Capability Library | Canonical packs, requirements checklist, READY only with trusted registration evidence |
| Evaluation Lab | Foundation offline suite inspection and requester-triggered run; baseline comparison |
| Project | Identity, durability, session authority, limitations |

`--demo` does not execute Workflows. `--project` without a trusted host keeps operational controls disabled.

## Trust boundary

See [ADR-045](../decisions/ADR-045-studio-operational-boundary.md) and [ADR-044](../decisions/ADR-044-studio-composition-and-local-operator-boundary.md).

Protected project information is not available on unauthenticated `/`, `/control-center`, or `/api/v1/inspection/*` when Studio is serving a real project.

Studio mutations are serialized in-process so overlapping requests cannot drop the durability writer lock while another mutation is still running. Cross-process exclusion remains the filesystem writer directory.

Mutation responses return bounded status fields only. Workflow output, model messages, and Tool payloads are not copied onto those endpoints.

## Independent distribution

`aao studio` resolves `@aao/control-plane/studio` from the current project, then from the CLI install, then the monorepo `apps/control-plane/dist/studio/start.js`. Packed `@aao/framework` still does not include React or the frontend (`AAO_STUDIO_UNAVAILABLE`). Optional tarballs are produced by `pnpm studio:pack`. The visual graph is a presentation of the canonical compiled plan; it is never an execution source.

## Evidence

Lifecycle status comes from durability. Trace overlays use `getAdvancedRunInspection` when a Trace store exists. Studio does not reconstruct Runs from events, invent token usage, or manufacture Audit rows from clicks.
