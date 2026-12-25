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
| `AAO_STUDIO_REQUESTER_TOKEN` | host `host.entry` principal | start / resume / cancel / retry an approved write / send remote links |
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

## Remote approvals

When `AAO_REMOTE_APPROVAL_PUBLIC_URL` is set, `aao studio --project` starts a second loopback listener for signed approval links. Studio shows whether a request was sent, the decision channel, who resumed the Run, and each retry. It never shows a link. `--demo` and the hosted demo do not start it. See [ADR-050](../decisions/ADR-050-remote-approvals.md) and the [live pilot](../guides/live-pilot-account-qualification.md).

| Variable | Meaning |
| --- | --- |
| `AAO_REMOTE_APPROVAL_PUBLIC_URL` | Address the reviewer opens. Turns the feature on |
| `AAO_REMOTE_APPROVAL_SECRET` | Signs links. At least 32 bytes |
| `AAO_REMOTE_APPROVAL_WEBHOOK_URL` | Receives one request per waiting Approval |
| `AAO_REMOTE_APPROVAL_FORMAT` | `webhook` (default) or `slack` |
| `AAO_REMOTE_APPROVAL_WEBHOOK_SECRET` | Signs the `webhook` format. Must differ from the link secret |
| `AAO_REMOTE_APPROVAL_PORT` | Local port, 4100 by default |
| `AAO_REMOTE_APPROVAL_TTL_MINUTES` | 60 by default, 1440 at most |

## Hosted sign-in

With `AAO_AUTH_MODE=hosted-oidc`, a separate server serves Studio to several people. Studio then shows a sign-in link instead of the token field, and the person, tenant, and roles in the header. Admins manage members and API keys under Settings. When the server no longer accepts the session, Studio removes everything it had loaded. The server checks tenant and role on every request; what Studio hides is only a convenience. See [ADR-052](../decisions/ADR-052-hosted-auth-and-multi-tenancy.md) and the [guide](../guides/hosted-installation.md).

## Several workers

When the project host returns a shared backend, Studio queues start, resume, and retry instead of running them. Overview counts queued, running, and parked work. A Run shows its worker, its attempt, and the time of the next retry. In this mode the in-process write queue and the filesystem writer lock are not used. See [ADR-051](../decisions/ADR-051-durable-multi-worker-runtime.md).

## Independent distribution

`aao studio` resolves `@aao/control-plane/studio` from the current project, then from the CLI install, then the monorepo `apps/control-plane/dist/studio/start.js`. Packed `@aao/framework` still does not include React or the frontend (`AAO_STUDIO_UNAVAILABLE`). Optional tarballs are produced by `pnpm studio:pack`. The visual graph is a presentation of the canonical compiled plan; it is never an execution source.

## Evidence

Lifecycle status comes from durability. Trace overlays use `getAdvancedRunInspection` when a Trace store exists. Studio does not reconstruct Runs from events, invent token usage, or manufacture Audit rows from clicks.
