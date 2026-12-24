# ADR-045: Studio operational boundary

Status: accepted

## Context

Sprint 36 delivered a read-only Studio shell with a local operator cookie. That identity (`local.studio.operator`) and a reusable bootstrap token were not a sufficient trust boundary for starting Workflows or resolving Approvals. Operators still needed a visual path through the canonical Framework API without turning Studio into a second runtime, Approval engine, or durability store.

## Decision

- **Host-attested identities.** The process issues three credentials: a one-time inspection token (`local.studio.viewer`), a process-scoped requester token bound to `host.entry`, and a process-scoped reviewer token bound to `reviewEntry`. Login never grants mutation authority by itself. The browser never supplies principals, roles, or permissions.
- **Server-side authorization.** `POST /api/v1/studio/workflows/:id/runs`, resume, cancel, and Approval resolve require the matching session authority, CSRF header `x-aao-studio-csrf`, exact Origin (scheme, host, port), `application/json`, and a 64 KiB body bound. Reviewer and requester hosts are loaded from the trusted project, not from the request.
- **Same Framework path as the CLI.** Mutations call `createAAO` on the trusted host (`prepareWorkflow` / `execute` / `resume` / `cancel` / `approvals.resolve`). Studio does not compile a parallel graph or persist Approvals itself.
- **Short writer ownership.** The file durability lock is claimed only around a mutation and released when this process owns `.writer.lock`, so CLI and reviewer operations are not blocked for the lifetime of the web server.
- **Protected project inspection.** With `--project`, `/`, `/control-center`, and `/api/v1/inspection/*` require a Studio session. `--demo` leaves them unauthenticated; the HTML routes now only redirect to Studio ([ADR-046](ADR-046-studio-is-the-only-operator-ui.md)).
- **One-time viewer bootstrap.** The inspection token is consumed on first successful session. Requester and reviewer tokens are revocable and process-scoped. Tokens are printed to stdout, never placed in URLs, browser storage, or logs.
- **Evidence honesty.** New Studio-enabled executions may record Trace and Audit under the project state root. Historical Runs without traces stay `unavailable`. Missing durations and token counts render as unknown, not zero. Fixture CRM mutations are `persisted_local_record`, never live-verified.

## What this boundary protects

- Casual cross-origin mutations and inexact loopback Origin spoofing.
- Unauthenticated reads of a real project through the legacy Control Center routes.
- Browser-chosen host modules, identities, or self-approval by the requester session.
- Blind replay of unresolved external outcomes (the Framework gate still owns that refusal).

## What this boundary does not claim

- Enterprise SSO, directory, or multi-user administration.
- Protection against other local OS users reading loopback or process stdout.
- Tamper-proof Audit against a compromised host.
- Live EspoCRM or Ollama verification.

## Alternatives rejected

- Elevating the Sprint 36 operator cookie to reviewer.
- Shelling out to `aao` from route handlers.
- Holding the durability writer lock for the whole Studio process.
- React Flow / extra SDK dependencies inside `@aao/framework`.

## Consequences

SDK candidate identity remains `0.1.0-alpha.8` because Framework artifacts are unchanged. Studio stays optional (`AAO_STUDIO_UNAVAILABLE` on an SDK-only install).
