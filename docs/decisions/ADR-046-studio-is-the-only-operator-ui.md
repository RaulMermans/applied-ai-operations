# ADR-046 — Studio is the only operator UI

Status: Accepted (Sprint 40)

Supersedes the server-rendered browser surface in [ADR-032](ADR-032-operator-inspection-control-center-foundation.md) and [ADR-033](ADR-033-guided-integration-run-inspection.md), and the "Control Center retained" clause of [ADR-044](ADR-044-studio-composition-and-local-operator-boundary.md). Their inspection contracts, CLI, JSON API and guards are unchanged.

## Context

`apps/control-plane/src/ui.ts` rendered a second operator UI over the evidence Studio already projects. Every inspection change had to be made and verified twice.

## Decision

- **One UI.** The server-rendered pages are removed. Studio now also shows the evidence only they had: execution counters, node execution map, attempts, unattributed evidence, diagnostics with suggested checks, Trace timeline, per-Run Approvals and evaluations, and per-company pack readiness.
- **One wording.** Counters and token accounting reach Studio already formatted by the `@aao/operator-inspection` formatters the CLI uses.
- **Legacy URLs redirect.** `/`, `/control-center`, `/control-center/runs/:runId` and `/control-center/companies/:companyId/packs/:packRef` answer `302` with an empty body to the process-attested Studio origin, never the request's Host. Record routes resolve the record first, so unknown identifiers are 404 and malformed ones 400. Without a Studio host these routes do not exist.
- **Guards unchanged.** Host, Origin, `Sec-Fetch-Site`, method and project-mode session checks still run before any legacy route.
- **Local demo needs a token.** `--demo` Studio reads require the process-issued token. The demo-mode inspection JSON API remains unauthenticated on loopback, as before.
- **Hosted demo stays public.** `hosted-demo.ts` issues no token, needs none, and registers no mutation.

## Consequences

- There is no longer a script-free operator page. Studio HTML runs same-origin script files only: `script-src 'self'`, without `unsafe-inline` or `unsafe-eval`. The security suite asserts the exact directive.
- `?nodeId=` on a legacy Run URL is dropped; select the node in Studio.
- `aao inspect` and `/api/v1/inspection/*` remain the script-free inspection paths.
