# AAO Studio

Studio is the optional visual operating environment for the existing AAO runtime. It is not an execution engine, chatbot, or workflow editor.

```text
AAO Studio frontend (apps/studio)
        |
        v
Existing Fastify control plane (apps/control-plane)
        |
        v
Authenticated read-only /api/v1/studio/*
        |
        v
Canonical project inspection + operator inspection
        |
        v
Framework durability / Trace / Audit / Evaluation
```

## Startup

```bash
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
# Demonstration fixtures
node apps/control-plane/dist/server.js --demo
# Trusted local project (host-selected)
node apps/control-plane/dist/server.js --project examples/account-qualification
```

From a repository checkout, `pnpm aao studio --demo` or `pnpm aao studio --project <dir>` resolve the control-plane entry without adding frontend packages to the SDK. An SDK-only install prints `AAO_STUDIO_UNAVAILABLE`.

Open `http://127.0.0.1:4000/studio` and paste the operator token printed as `AAO_STUDIO_OPERATOR_TOKEN=…`. Existing `pnpm dev:control-plane` still starts the Control Center.

## Surfaces

| Route | Sprint 36 |
| --- | --- |
| Overview, Workflows, Runs, Run detail, Approvals, Integrations | Functional, read-only |
| Capability Packs, Evaluations, Audit, Settings | Explicitly unavailable |

Polling and the Refresh action are the update model. Approval and rejection remain CLI commands through the trusted host.

See [ADR-044](../decisions/ADR-044-studio-composition-and-local-operator-boundary.md).
