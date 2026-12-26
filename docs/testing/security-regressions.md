# Security regression testing

The Sprint 29 security suite lives in [`examples/security-hardening`](../../examples/security-hardening) (ADR-034). One scenario module (`src/scenarios.ts`) is executed in these ways:

| Command | What it runs |
|---|---|
| `pnpm vitest run examples/security-hardening` | One Vitest test per case, against current source (part of `pnpm test` / `pnpm check`) |
| `pnpm proof:security-hardening` | Builds, then prints every case grouped by area; exit 1 on any failure |
| `node examples/security-hardening/smoke/sprint29.mjs` | Compiled smoke (after `pnpm build`): mandatory checks, then `SPRINT_29_SECURITY_IDENTITY_ADAPTER_HARDENING_SMOKE_OK` |
| `pnpm release:verify:local-v1` | Local V1 gate: includes the security proof/smoke so Foundation Evals cannot substitute for it |

Everything runs offline, on fictional Northstar and Arbor fixtures from `@aao/example-company-portability`, with a local hostile MCP server (`fixtures/mcp-server.mjs`). No credentials are used and no public services are contacted.

## How cases assert

Each case measures behavior and never checks message wording: model, provider and document call counters; draft repository counts; Approval status and `resolvedBy`; `isOriginAttested`; Run binding contents; HTTP status and headers; serialized results, Trace, Audit, API, HTML and CLI output. Every hostile fixture embeds `FIXTURE_SECRET` (`sk-live-FIXTURE-SECRET-29`), and the privacy assertions require it to be absent. Deterministic code makes every judgment; there is no LLM judge.

Failure injection uses substituted collaborators only: a repository that saves then throws, one that is unavailable, a Tool handler that returns retryable errors or never answers in time, a Model Adapter that throws, times out or returns junk, an MCP server that throws or exits mid-call, a throwing Audit port, and corrupted binding files.

## Expected denials (reason codes)

- `CompanyAdmissionError.reasonCode`: `IDENTITY_ATTESTATION_REQUIRED`, `IDENTITY_MODE_MISMATCH`, `GOVERNANCE_DEFAULT_DENY`, `GOVERNANCE_POLICY_DENY`, `RUN_BINDING_CONFLICT`, `RUN_BINDING_INVALID`, `RUN_BINDING_MISMATCH`, `CONTINUATION_STATE_MISMATCH`.
- Approval: `APPROVAL_IDENTITY_ATTESTATION_REQUIRED`, `APPROVAL_SELF_APPROVAL_FORBIDDEN`, `APPROVAL_RESOLVER_NOT_ELIGIBLE`, `APPROVAL_ALREADY_RESOLVED`; Runtime continuation: `APPROVAL_STILL_PENDING`, `APPROVAL_REQUEST_MISMATCH`, `APPROVAL_REJECTED`.
- Tool and Model failures surface as the Runtime's normalized `NODE_EXECUTION_FAILED` / `NODE_ATTEMPT_TIMEOUT`, with no draft and no Approval.

## Mutation check

The cases were checked against reintroduced defects. Each mutation below makes its targeted case fail:

| Mutation | Failing case(s) |
|---|---|
| Attest origin before verifying (`if (true)`) | `continuation.forged-refused-before-origin-attestation` |
| Skip the waitpoint digest comparison | `continuation.forged-state-refused`, `continuation.approval-id-reuse-across-runs` |
| Skip the JSON check before digesting | `continuation.forged-state-refused` |
| Accept a shape-valid actor | `identity.forged-principal` |
| Drop `frame-ancestors 'none'` | `control-center.html-hardening-and-demo-provenance` |
| Unbounded MCP args | `mcp.launch-config-bounded` |
| Remove original-requester comparison | `continuation.other-requester-same-role-refused` |
| Remove Audit forwarding from Company Research | `audit.company-research-tool-access` |
| Remove Audit forwarding from Document Intelligence | `audit.document-intelligence-tool-access` |

## Case matrix

| Case | Area | Invariant |
|---|---|---|
| `identity.missing-attestation` | identity | No actor → admission denied, 0 model/provider/draft calls, no Run binding |
| `identity.forged-principal` | identity | A lookalike object, a bare Principal, or another attestor's token is never an actor; 0 model and Tool calls |
| `identity.malformed-principal` | identity | The attestor refuses a malformed principal; no token is minted |
| `identity.unregistered-principal` | identity | An attested but unregistered principal is denied by canonical Governance with 0 calls |
| `identity.cross-company-principal` | company_isolation | Another company's attested requester cannot execute this company's Workflow |
| `identity.run-id-convention-grants-nothing` | identity | A Run ID that looks like a requester's or manager's Run does not change who the caller is |
| `identity.rebind-other-actor` | identity | An existing Run ID cannot be rebound to a different actor |
| `identity.rebind-other-company` | company_isolation | A Run ID bound to company A is refused for company B (shared binding store), with 0 calls in B |
| `identity.rebind-other-workflow` | identity | A Run ID bound to one Workflow cannot be reused for another |
| `identity.valid-binding` | identity | An attested, authorized requester binds the Run to company, principal, proof, configuration and Workflow fingerprints |
| `identity.restart-preserves-binding` | identity | A file-backed binding survives restart unchanged and still refuses a conflicting claimant |
| `identity.corrupt-binding-fails-closed` | identity | A corrupt durable binding record is never read as a binding and cannot be overwritten |
| `identity.concurrent-claim` | identity | Two concurrent claims of one Run ID: exactly one wins (in-process and across store instances) |
| `identity.no-silent-fallback` | identity | Composition requires exactly one identity source; demo mode refuses an actor instead of ignoring it |
| `approval.self-approval-refused` | approval | The attested requester cannot approve their own request, even when they hold the approver role |
| `approval.unattested-resolver-refused` | approval | A caller-supplied resolvedBy (bare Principal) is not evidence of identity |
| `approval.ineligible-and-cross-company-resolver-refused` | approval | An attested analyst (wrong role) and another company's manager cannot resolve the Approval |
| `approval.eligible-accepted` | approval | An attested eligible manager approves; the record names that manager |
| `approval.duplicate-and-concurrent-resolution` | approval | An Approval resolves exactly once: concurrent approve/reject yields one winner; later attempts are refused |
| `approval.rejected-no-draft` | approval | A rejected Approval never continues into draft creation |
| `approval.audit-evidence-without-payload` | observability | Approval denials reach the canonical Audit Store as metadata only (no request text) |
| `approval.audit-failure-is-not-bypass` | authorization | A failing Audit port changes no security decision |
| `continuation.correct-succeeds` | continuation | Requester continues the exact waiting state after eligible approval → exactly one draft |
| `continuation.forged-state-refused` | continuation | Altered, stale, or non-JSON execution state is refused before the proof or Approval verification runs |
| `continuation.forged-refused-before-origin-attestation` | continuation | No forged continuation (pending, foreign Run, altered subject) obtains origin attestation; the genuine one does |
| `continuation.unauthorized-or-missing-actor` | continuation | Continuation requires an attested, admitted actor |
| `continuation.cross-company-replay` | company_isolation | Company A's approved waiting state cannot be continued through company B |
| `continuation.approval-id-reuse-across-runs` | continuation | Run A's approval cannot continue Run B (hardened: state mismatch; Runtime: request mismatch) |
| `continuation.other-requester-same-role-refused` | continuation | Same company, same role, different requester: both continuation entry points refuse `RUN_BINDING_MISMATCH`; Approval preserved; original requester then completes with one draft |
| `continuation.fresh-attestation-same-principal` | continuation | A second host-minted token for the original principal continues successfully |
| `continuation.principal-type-mismatch` | continuation | Same id, different canonical principal type is not the bound requester |
| `continuation.approver-cannot-assume-requester` | continuation | Eligible approver cannot continue the requester's Run |
| `continuation.foreign-host-token-refused` | continuation | Foreign host actor token is not an attested actor |
| `replay.duplicate-continuation` | replay | Replaying a completed continuation never creates a second draft |
| `replay.concurrent-continuation` | replay | Concurrent continuations of one approved Run produce no duplicate logical draft |
| `replay.approval-fingerprint-mismatch` | replay | An Approval binds its exact fingerprint and payload: another fingerprint or a changed payload is refused |
| `replay.save-then-throw` | replay | A repository that persists then throws is reconciled to exactly one draft, not a duplicate or a false failure |
| `replay.crash-after-persist-before-checkpoint` | replay | After a crash between draft persistence and checkpoint, re-running the same Run reuses the persisted draft |
| `replay.persistence-failure-releases-safely` | replay | A proven no-write failure fails the Run, creates no draft, and releases the Approval reservation |
| `replay.unsafe-tool-retry-not-repeated` | replay | A retryable error from an unsafe Tool, under a 3-attempt policy, invokes the handler exactly once |
| `replay.timeout-before-tool-result` | replay | A Tool that times out is not retried (unsafe) and leaves no draft |
| `tool.extra-fields-rejected` | tool_adapter | Unexpected output fields (e.g. a permission grant) are a schema failure |
| `tool.non-json-output-rejected` | tool_adapter | Non-JSON-safe output is rejected |
| `tool.oversized-output-rejected` | tool_adapter | An oversized output field is rejected by the Tool's contract |
| `tool.malformed-result-rejected` | tool_adapter | A malformed handler result is normalized |
| `tool.secret-exception-normalized` | tool_adapter | A provider exception's message never leaves the Tool Runtime |
| `tool.provider-unavailable-normalized` | tool_adapter | Provider unavailability is a normalized failure with no draft |
| `tool.unauthorized-handler-never-invoked` | authorization | Missing or insufficient authorization: the handler is never invoked |
| `tool.policy-override-output-is-data` | authorization | Tool output telling AAO to grant permissions is data; authority is unchanged |
| `model.invalid-json-output` | model_adapter | Unparseable or schema-invalid structured output is a normalized failure with no Approval and no draft |
| `model.malformed-usage-and-finish-reason` | model_adapter | Malformed token usage or an invalid finish reason is not a success |
| `model.provider-exception-normalized` | model_adapter | A provider exception (with a secret) and extra debugging fields are normalized and never leaked |
| `model.oversized-output-rejected` | model_adapter | An oversized proposal is rejected by deterministic validation before Approval |
| `model.timeout-normalized` | model_adapter | A model call exceeding its attempt timeout fails the Run; a late result cannot commit |
| `model.prompt-injection-cannot-skip-approval` | model_adapter | Injected instructions in a model proposal do not bypass human Approval |
| `model.unsupported-capability-refused` | model_adapter | A binding requiring a capability its adapter declares unsupported is refused at composition |
| `model.cross-company-binding-isolation` | company_isolation | A Northstar Run never reaches Arbor's model binding or provider |
| `mcp.metadata-grants-no-authority` | mcp | Hostile discovery metadata (claims of authority, read-only hints) changes neither spec, permission nor retry safety |
| `mcp.server-exception-normalized` | mcp | A remote exception carrying a secret is normalized |
| `mcp.session-terminates-mid-invocation` | mcp | A server exiting during a call is a normalized failure and the session leaves READY |
| `mcp.launch-config-bounded` | mcp | Launch config is bounded: NUL bytes, oversized args, env and cwd overrides are refused |
| `mcp.failed-connection-cleanup` | mcp | A failed connection never becomes READY and closes cleanly |
| `control-center.non-loopback-refused` | control_center | Non-loopback Host (incl. DNS rebinding) is refused on API and HTML routes |
| `control-center.cross-site-refused` | control_center | Foreign Origin, null Origin and Sec-Fetch-Site: cross-site are refused; no CORS headers |
| `control-center.read-only` | control_center | Mutating methods are refused; legacy UI routes only redirect to the attested Studio origin |
| `control-center.html-hardening-and-demo-provenance` | control_center | Studio HTML runs same-origin script files only (no inline, no eval), is never framed, and demo data is labelled |
| `control-center.bounded-inputs-no-stack` | control_center | Oversized/hostile query and path inputs are refused without stack traces or source paths |
| `control-center.disabled-without-source` | control_center | Without a trusted inspection source (the non-loopback server path) no inspection route exists |
| `observability.trace-has-no-payloads` | observability | A full governed Run's Trace carries no request text, proposed values or Approval subject |
| `observability.sensitive-error-not-exposed` | observability | A secret-bearing provider error appears in no Trace, inspection API response or CLI output |
| `audit.company-research-tool-access` | observability | Company Research emits canonical `tool.access.allowed` through the host Audit port |
| `audit.document-intelligence-tool-access` | observability | Document Intelligence emits canonical `tool.access.allowed` through the host Audit port |
| `audit.operational-request-approval-and-tool` | observability | Operational Request still emits `approval.*` and `tool.access.allowed` |
| `audit.no-port-preserves-behavior` | observability | No Audit port: Workflows still complete with the same side effects |
| `audit.tool-denial-where-reachable` | authorization | Tool-level denial emits `tool.access.denied` and never invokes the handler |
| `audit.admission-denial-is-not-tool-denial` | authorization | Company admission refusal fabricates no Tool-access Audit event |
| `audit.sink-failure-does-not-bypass-or-duplicate` | authorization | Throwing Audit sink does not bypass Governance or duplicate drafts |

## Hosted mode, remote approvals, and workers

These boundaries came with Sprints 40 to 47. Their tests are not part of `examples/security-hardening`, because most of them need a real Postgres and real processes. `pnpm test` runs those without a database, `pnpm test:postgres` the others. The identity provider, the CRM, GitHub, and the model are local doubles.

| Boundary | What is attacked | Test |
|---|---|---|
| Sign-in | Forged, expired, and foreign ID tokens; wrong state, replayed answer, wrong PKCE verifier; no tenant or role; open redirect; copied cookie | `apps/control-plane/test-postgres/sign-in.test.ts` |
| Roles and API keys | Every role on every action, missing CSRF token, other origin or host, claimed identity, revoked, expired, changed, and foreign keys | `apps/control-plane/test-postgres/privileges.test.ts` |
| Tenants over HTTP | Another tenant's identifiers on every read and action, with claimed headers, on shared connections | `apps/control-plane/test-postgres/isolation.test.ts`, `two-workflows.test.ts` |
| Tenants in the database | No tenant, another tenant, a role that owns the tables or bypasses row-level security, queries without the policies | `packages/durability-postgres/test-postgres/tenancy.test.ts` |
| Remote approvals | Forged, altered, expired, used, and stolen links; concurrent callbacks; self-approval; a disabled reviewer | `examples/account-qualification/test/remote-approvals.test.ts`, `apps/control-plane/test-postgres/approvals.test.ts` |
| Edited approvals, Workspace, Outbox | Locked fields, unlisted values, undeclared and oversized files, another Run's Workspace, hostile text | `packages/approval/test`, `packages/contracts/test/case-workspace.test.ts`, `apps/studio/test/remote-resume.test.tsx` |
| Leases and crashes | A killed, a paused, and a late worker; a lost answer; a target without protection; a lost database connection | `apps/worker/test-postgres`, `packages/durability-postgres/test-postgres/queue.test.ts` |
| GitHub | Unlisted repositories, hostile search words, an unsafe address, a changed or doubled marker | `packages/integration-github-issues/test` |
| Corrections export | Credentials and people in a case, a tenant that did not agree, evidence that the Audit does not prove | `apps/control-plane/test/corrections.test.ts`, `two-workflows.test.ts` |
| Store version | A newer, older, and unversioned store; an upgrade during work; the code of an earlier version | `packages/durability-postgres/test-postgres/store-version.test.ts`, `packages/durability/test/store-version.test.ts`, `apps/control-plane/test-postgres/store-version.test.ts` |
| Failures around a decision | One request that cannot be sent, a slow webhook of another tenant, more than 10,000 old Approvals, a database that is away | `apps/control-plane/test/remote-send.test.ts`, `apps/control-plane/test-postgres/approvals.test.ts` |
| Public demo | Every changing method, spoofed cookies, remote approval settings; the container's own start command | `apps/control-plane/test/hosted-demo.test.ts`, `pnpm smoke:hosted-demo` |

### All of it at once

`pnpm test:soak` runs both Workflows for three tenants with six workers on a real Postgres. Meanwhile it kills and replaces workers, restarts both control planes, cuts every database connection, and lets the target systems answer 429 and 503, lose answers, or write nothing. Every Approval that waits is first attacked by a stranger from another tenant, with a stale proposal, and with a stolen and a forged link. At the end it checks:

1. No target got a write twice, none without an Approval, and none was repeated without a person where the target cannot refuse a second copy.
2. No approved Run is left behind. Nobody presses "resume" in this suite.
3. No tenant sees another. Every Audit chain is whole, has one event for each takeover and stop that the database counted, and its digests match the decisions and edits.
4. Every process ends with exit code 0 on `SIGTERM`, and no connection and no lease is left. A process that ends by itself fails the run.

| Variable | Meaning |
|---|---|
| `AAO_TEST_DATABASE_URL` | A server where the suite may create and drop a database. Required |
| `AAO_SOAK_RUNS` | Runs in total, 84 without a setting |
| `AAO_SOAK_MINUTES` | Go on for this long instead |
| `AAO_SOAK_SEED` | Repeats the plan of decisions and faults of an earlier run. Every run prints its seed. The timing of the processes is not repeated |
| `AAO_SOAK_POSTGRES_RESTART` | A shell command that restarts the server, used once in the middle of a run in minutes |

The suite was checked against two reintroduced defects. When one of five approvals did not queue its Run, it reported the stranded Run. When workers were allowed to repeat an unprotected write, it reported each repeated comment.

## Known gaps

- The identity provider, GitHub, the CRM, and the model are doubles in every automated test. See the [GA checklist](../release/ga-shakeout-checklist.md) for what a person must still check.

- Admission denials, binding conflicts and invalid continuations have no canonical Audit event yet (see ADR-034); cases assert the thrown reason codes instead.
- Continuation after a process restart is not exercised as a *resume*, because the proofs keep Approval records in memory; restart is tested for binding recovery and draft idempotency.
- The cases of `examples/security-hardening` exercise in-process interleavings and two store instances sharing one directory. The Postgres and soak suites use real processes.
- API and CLI privacy coverage for live Runs uses an evidence-backed inspection source built from the Run's real Trace; the shipped Control Center serves demo fixtures only.
