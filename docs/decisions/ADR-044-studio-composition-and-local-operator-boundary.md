# ADR-044: Studio composition and local operator boundary

Status: accepted

## Context

Sprint 27 shipped an unauthenticated, loopback, GET-only Control Center over server-rendered HTML. Sprint 33–35 made persisted Runs and Approvals inspectable through `inspectDurableRun` / `listDurableApprovals`. Operators still had no visual product that could attach to one trusted local project without inventing a second execution engine.

Studio must remain optional. The Framework SDK cannot take React, Vite, or Fastify as a default dependency.

## Decision

- **One Fastify process.** `apps/control-plane` serves the existing Control Center, the inspection API, and AAO Studio. There is no second backend, database, or WebSocket layer.
- **Optional frontend package.** `apps/studio` is a React + Vite SPA. Its dependencies stay out of the `@aao/framework` closure. `aao studio` resolves `@aao/control-plane/studio` at runtime from the repository (or fails with `AAO_STUDIO_UNAVAILABLE` on an SDK-only install).
- **Trusted host selects the project.** `--demo` or `--project <dir>` is process configuration. Browser query parameters cannot select filesystem paths, load host modules, or mint principals.
- **Read-only Studio API** under `/api/v1/studio/*` projects existing operator-inspection DTOs plus durable Run inspection. Lifecycle status comes from durability, never from Trace reconstruction. This sprint adds no operational mutation endpoints.
- **Local operator session.** The process prints a one-time operator token to stdout (not JSON logs). `POST /api/v1/studio/session` with that token sets an HttpOnly `SameSite=Strict` cookie. The token is never placed in URLs, `localStorage`, or committed files. Loopback Host/Origin/`Sec-Fetch-Site` checks remain. CSP is `default-src 'none'` plus self scripts/styles.
- **Evidence classes.** Demonstration fixtures, persisted local records, and live provider verification are distinct labels. A completed fixture-backed Run is never `live_provider_verified`.
- **Control Center retained.** `/` and `/control-center` remain the unauthenticated HTML fallback. *Superseded by [ADR-046](ADR-046-studio-is-the-only-operator-ui.md).*

## What this boundary protects

- Casual cross-site reads of Studio JSON from a non-loopback Origin.
- Unauthenticated browser access to Studio APIs.
- Browser-supplied project roots and mutation of Approvals/Runs through Studio.

## What this boundary does not claim

- Enterprise SSO, multi-tenant isolation, or production authentication.
- Protection against other local OS users reading loopback or the process stdout token.
- Verified connectivity of external providers.

## Alternatives rejected

- Next.js or a second Node server.
- Putting Vite/React inside `@aao/framework`.
- Token in the URL as a bootstrap link.
- Frontend-owned Approval state.

## Consequences

SDK identity stays `0.1.0-alpha.8`. Studio is a product surface, not a distributed Framework artifact.
