# Sprint 36 — Studio foundation and operator experience

Status: **implementation complete against persisted local records; live EspoCRM/Ollama remain unverified**. SDK identity unchanged at `0.1.0-alpha.8`.

## 1. What developers and operators can now do

Open AAO Studio, authenticate with a process-issued local operator token, connect to an explicitly selected project or the demonstration source, and inspect canonical Workflows, persisted Runs, Approvals, and integration declarations. Approval decisions still go through `aao approvals` and `aao resume`.

## 2. Screenshots

Captured from the running Studio UI:

- [Overview](../studio/studio-36/overview.png) (1440×900)
- [Overview at 1280×800](../studio/studio-36/overview-1280.png)
- [Workflows](../studio/studio-36/workflows.png)
- [Runs](../studio/studio-36/runs.png)
- [Run detail](../studio/studio-36/run-detail.png)
- [Approval inbox](../studio/studio-36/approvals.png)

## 3. Startup

See [Studio architecture](../../architecture/studio.md). Demo vs project is a process flag, not a browser path.

## 4. Visual identity

Default dark graphite shell, cool muted accent, sans UI type, mono identifiers, status badges that include labels (not color alone). Wordmark is a four-cell geometric mark plus “AAO / STUDIO”.

## 5. Architecture

ADR-044: one Fastify control plane, optional Vite/React frontend, read-only `/api/v1/studio/*`, Control Center HTML retained.

## 6. Project connection

`--project` uses `@aao/framework/project` and a read-only durability store. Browsers cannot change the root.

## 7. Persistent Run proof

`examples/account-qualification/test/studio-inspection.test.ts` starts a qualification Run, shows `WAITING` plus a pending Approval in Studio, resumes after a labelled reviewer, and shows `COMPLETED` with confirmed external-action evidence. Evidence class remains `persisted_local_record`, not live verification.

## 8. Operator boundary

HttpOnly SameSite cookie, loopback Host/Origin, unauthenticated 401, no mutation routes, no secrets in Studio payloads. Not SSO.

## 9. Sprint 35 live verification

`SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`. Fail-closed `AAO_EXECUTION_MODE=live` never falls back to fixture CRM or the scripted model. Provider identity is pinned on the durability root.

Live setup (authorized disposable instance only):

```bash
export AAO_EXECUTION_MODE=live
export AAO_ESPOCRM_BASE_URL=http://127.0.0.1:8080
export AAO_ESPOCRM_API_KEY=…          # never commit
export AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS=<real-espocrm-account-id>
export AAO_MODEL_PROVIDER=ollama
export AAO_OLLAMA_BASE_URL=http://127.0.0.1:11434
export AAO_OLLAMA_MODEL=<pulled-model>
# Compose: examples/account-qualification/deploy/espocrm.compose.yaml (operator-authorized hosts only)
aao run account-qualification --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
```

This environment did not run Docker or Ollama.

## 10. Known limitations

No Studio mutations, no graph inspector, no Integration Hub, no `aao studio` inside a packed SDK tarball, no live provider health probe.

## 11. Decisions without explicit guidance

Retained Control Center HTML. Default `aao studio` without `--project` is demonstration mode. SDK version not advanced.

## 12. Git

Branch `cursor/sprint-36-studio-foundation-a2df`. Not pushed (assignment).

## 13. Sprint 37

Interactive Run inspector, node/attempt views, and canonical Approval actions through the existing Framework API.

Markers (verified in this environment):

- `SPRINT_36_STUDIO_FOUNDATION_COMPLETE`
- `AAO_STUDIO_REAL_PROJECT_INSPECTION_VERIFIED`
- `AAO_STUDIO_OPERATOR_BOUNDARY_VERIFIED`
- `AAO_STUDIO_VISUAL_ACCEPTANCE_COMPLETE` (after screenshot review of the running UI)
- `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`
