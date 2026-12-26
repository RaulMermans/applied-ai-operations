# Threat model

Status: updated in Sprint 47. The first part covers AAO on one computer, inside one trusted host process (Sprint 29, [ADR-034](../decisions/ADR-034-security-identity-adapter-hardening.md)). Its executable truth is `examples/security-hardening` (`pnpm proof:security-hardening`). [Hosted mode and workers](#hosted-mode-remote-approvals-and-workers) covers what Sprints 40 to 47 added, with the tests that prove it on a real Postgres.

## Trust boundaries

| Boundary | Trust assumption | Enforced by |
|---|---|---|
| Trusted host application | Authenticates people/services, mints `AttestedActor`s, registers capabilities, owns stores | Out of AAO; a compromised host is out of scope |
| External request (run ID, request body, serialized state) | Untrusted data | Schema validation, admission, Run binding |
| Run ID | An identifier, never authentication evidence | `TrustedRunBinding` (identity is bound to it once) |
| Workflow input | Untrusted | Workflow intake validators |
| Model output | Untrusted | Model Runtime validation + deterministic proposal validation |
| Tool arguments / Tool output | Untrusted | Tool Runtime input/output schemas, JSON safety |
| Remote MCP server | Untrusted capability provider | Host-owned spec, private session binding, Tool Runtime |
| Model Adapter response | Untrusted | Model Runtime result validation, failure normalization |
| Approval request | Must be verified | Canonical Approval Engine (fingerprint, eligibility) |
| Approval resolution | Requires an eligible, attested human actor | Engine eligibility + separation of duties; hardened facade requires `AttestedActor` |
| Continuation state | Untrusted unless it is exactly what the host recorded | Run binding + waitpoint digest + Runtime continuation checks |
| Durable checkpoint / binding record | Integrity-checked recovery evidence, not authority | Schema validation on read; corrupt records fail closed |
| Local inspection API | Local-only, **not authenticated** | Loopback Host/Origin/Sec-Fetch-Site guard, GET-only, demo data by default |
| AAO Studio API | Local-only, **process-issued operator session** | Loopback binding, HttpOnly SameSite cookie, no URL tokens, read-only inspection; not SSO or multi-user OS isolation |
| Capability Pack metadata | Requirements, not authority | Pack compatibility is evidence-backed (ADR-031/033) |

## Attacker capabilities tested

The attacker controls **data that reaches the host's entry points**, not host code:

- submit arbitrary Run IDs, including IDs resembling another user's Run or a demo naming convention;
- pass lookalike actor objects, bare `Principal` objects, or tokens from another attestor;
- reuse a Run ID across actors, Workflows or companies, concurrently or after restart;
- continue another requester's waiting Run using a valid same-company, same-role attestation;
- alter, replay or reorder serialized `RuntimeExecutionState` (subject, revision, wait reference, extra fields);
- replay Approval IDs across Runs, resolve concurrently, or submit a caller-chosen `resolvedBy`;
- operate a malformed, slow, secret-leaking or prompt-injecting Model Adapter or Tool provider;
- operate a hostile MCP server (authority claims in metadata, exceptions with secrets, mid-call exit);
- send cross-site or DNS-rebound HTTP requests to the local Control Center, oversized inputs, or mutating methods.

Every capability above has at least one case in [`docs/testing/security-regressions.md`](../testing/security-regressions.md).

## Hosted mode, remote approvals, and workers

| Boundary | Trust assumption | Enforced by |
|---|---|---|
| Browser → hosted control plane | Untrusted. Headers and body fields that name a tenant, a role, or a person count for nothing | Signed `__Host-` cookie, session row in the database, CSRF token, own origin only ([ADR-052](../decisions/ADR-052-hosted-auth-and-multi-tenancy.md)) |
| Identity provider → AAO | Trusted for who a person is, their tenant, and their roles | Authorization code with PKCE, state, nonce, exact issuer and audience. No matching tenant or role means 403, never a default |
| API key | Belongs to one tenant and is no person | Two routes only. Starts Runs, reads its own, cannot approve. Only a hash is stored |
| Tenant → tenant | Hostile | A tenant condition in every query, and forced row-level security for a role that owns nothing. AAO refuses to start with a role that could bypass it |
| Link for a remote approval | Untrusted until verified. It proves possession, not identity | HMAC over Run, Approval, digest, reviewer, decision, and expiry; used once. Hosted mode also needs the sign-in of that reviewer ([ADR-050](../decisions/ADR-050-remote-approvals.md)) |
| Reviewer's edit | Untrusted | Only the fields and values that the Workflow lists. The approved payload gets its own digest, and only that payload can run ([ADR-048](../decisions/ADR-048-edited-approvals.md)) |
| Case Workspace and Outbox | Written by a model from untrusted sources, read by a person | Declared file names, size limits, shown as inert text without HTML or remote images ([ADR-054](../decisions/ADR-054-case-workspace-and-outbox-contract.md)) |
| Worker → database | A worker can stall, die, or wake up late | A lease with a fencing number that the database checks at every write ([ADR-051](../decisions/ADR-051-durable-multi-worker-runtime.md)) |
| Worker → target system | The answer can be lost | A write is repeated without a person only where the target refuses a second copy, or said that it did nothing. Everything else stops for a person |
| GitHub issue text | Untrusted | Listed repositories only, cleaned and bounded text, a fixed set of labels and actions |
| Exported corrections | Leave the installation as files | Only for a tenant that agreed, redacted, and only for what the Audit chain proves ([ADR-053](../decisions/ADR-053-human-corrections-as-regression-cases.md)) |
| Another version of AAO | Not trusted with this store | The database refuses its writes. A file store refuses to open, and an older version cannot take its lock ([ADR-055](../decisions/ADR-055-store-version.md)) |
| Public demo | Open to anyone | Fixtures only. No session, database, identity provider, credential, or route that changes anything |

### Residual risks in hosted mode

- **AAO limits no request rates and ends no TLS.** The proxy in front must do both.
- **A role taken away at the provider can stay valid for up to eight hours.** An admin can disable the person at once.
- **Disabling an admin does not revoke the API keys they created.**
- **A Run that an API key started has no person who can retry it.** If its write stops for a person, someone must settle it in the target system and start a new Run.
- **The control plane and the workers hold the credentials of all their tenants in memory.** Code that runs in these processes can reach every tenant. Tenants that must not share a process need separate installations.
- **The owner of the database can change anything.** The Audit chain shows a changed or missing event. It does not stop an owner who rewrites the whole chain.
- **An older version can read an upgraded file store.** It cannot write to it.
- **The store version stops mistakes, not attackers.** Whoever has the runtime role's password can declare any version.
- **A request that is still on its way when a person repeats an unprotected write can arrive too.** The person decides after looking at the target.

## Out of scope (no guarantee is claimed)

- A compromised trusted host, or any code running inside the host process (it can mint actors).
- Other local OS users or processes reading the loopback Control Center or local files.
- Cryptographic or remote attestation of identity.
- Sandboxing of MCP executables the host chooses to launch.
- Exactly-once external network effects without provider-side idempotency.
- Prompt injection resistance beyond deterministic validation and mandatory human Approval.
- Isolation of hostile companies in local mode. They share one host process. Hosted mode separates tenants, see above.
