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

Tokens never go in the URL, `localStorage`, or committed files. An SDK-only install prints `AAO_STUDIO_UNAVAILABLE`.

## Surfaces

| Route | Sprint 37 |
| --- | --- |
| Overview | Metrics, recent Runs, unresolved external-action counts |
| Workflow explorer | Compiled graph, node kinds, start Run (requester + enabled host) |
| Run inspector | Execution graph overlay, attempt timeline, context, external actions |
| Approvals | Exact subject, before/after diff, approve/reject through the Approval API |
| Audit | Authoritative records when the project audit store exists |
| Integrations | Declarations only; live providers remain `NOT_VERIFIED` |
| Capability Packs, Evaluations, Settings | Explicitly unavailable (Sprint 38) |

`--demo` does not execute Workflows. `--project` without a trusted host keeps operational controls disabled.

## Trust boundary

See [ADR-045](../decisions/ADR-045-studio-operational-boundary.md) and [ADR-044](../decisions/ADR-044-studio-composition-and-local-operator-boundary.md).

Protected project information is not available on unauthenticated `/`, `/control-center`, or `/api/v1/inspection/*` when Studio is serving a real project.

## Evidence

Lifecycle status comes from durability. Trace overlays use `getAdvancedRunInspection` when a Trace store exists. Studio does not reconstruct Runs from events, invent token usage, or manufacture Audit rows from clicks.
