# ADR-052: Hosted sign-in, roles, and tenant isolation

Status: accepted (Sprint 44). It builds on [ADR-051](ADR-051-durable-multi-worker-runtime.md) and changes [ADR-050](ADR-050-remote-approvals.md) for hosted mode only. Local mode and the public demo keep every earlier rule.

## Context

Until now one requester and one reviewer were named in project code. A worker acted as the one requester its host named, and a remote link proved possession, not identity. That is right for one operator on one computer. It is wrong as soon as several people, or several customers, share an installation.

## Decision

**Three modes, one per server.** `AAO_AUTH_MODE` is `local` (default), `hosted-demo`, or `hosted-oidc`. Each server entry serves one mode and refuses to start in another. A hosted process therefore cannot fall back to local tokens, a default tenant, or a default person.

**Identity comes from the provider.** Sign-in is OpenID Connect with discovery, authorization code, PKCE `S256`, state, and nonce. A sign-in attempt is a database row that works once, for ten minutes, in the browser that started it. AAO checks the ID token with one algorithm that the operator names. What the token says about its own algorithm is not trusted. Issuer, audience, expiry, not-before, and nonce must match. An unknown key ID causes a new look at the provider's keys. No provider token is stored.

**A person is issuer plus subject.** The ID is `user.` and a hash of both. An email address can change hands, so it is only shown, never used.

**Roles come from claims, at every sign-in.** The operator's file maps claim values to roles. No matching tenant or no role means 403. A session lasts at most eight hours, and its row in the database decides, not the cookie. An admin can disable a member at once, but cannot grant a role.

| Role | May do |
| --- | --- |
| `viewer` | Read everything in the tenant, as every other role may |
| `requester` | Start Runs. Resume, retry, or cancel their own |
| `reviewer` | Approve, edit and approve, or reject Runs that they did not ask for |
| `admin` | Manage members and API keys. View the policy, which stays in project code |

A person can hold several roles. Holding `requester` and `reviewer` does not allow self-approval: Governance compares the two people for every decision.

**Each Run stores its requester.** The Run row holds it, and it cannot change. Approvals, checkpoints, jobs, and Audit belong to that Run. A worker reads it there and builds the project host for that person and that tenant. It never takes it from a job, a setting, or a request. If the person has been disabled, the job is parked and nothing is written.

**Three names in the evidence.** `run.resumed` records the requester, the approver, and the worker that resumed it (`worker:<id>`). On Postgres this also replaces `aao.auto-resume` in local mode.

**API keys.** A key belongs to one tenant, starts Runs as `apikey.<id>`, and reads only the Runs it started. It works on two routes and nowhere else, so it cannot approve. The admin who created a key cannot approve its Runs either. The database holds a SHA-256 hash of the key's 256 random bits, compared in constant time. A key can expire and can be revoked. A request that names another identity in its body is refused, not corrected.

**Remote links need the right person.** In hosted mode the page asks for sign-in and comes back. The signed-in person must be the reviewer named in the link, in the link's tenant, and must not be the requester. This check comes before the link counts as used, so a thief cannot burn it. Each eligible reviewer gets an own link, and the first decision wins. Approval by a direct webhook call is off, because it cannot prove who decided.

**The database isolates tenants too.** Every table has `tenant_id` first in its keys and indexes. Row-level security is forced on all of them, with `USING` and `WITH CHECK`. Every statement, reads included, runs in a transaction that sets the tenant with `set_config(…, true)`, so a pooled connection keeps nothing. The runtime role is not a superuser and does not own the tables. Hosted processes check this and refuse to start otherwise. Every query also names the tenant itself, so there are two independent barriers.

**Workers serve all tenants in turn.** A worker asks each tenant for work inside that tenant's scope and rotates, so a busy tenant cannot starve another. The host gets only the variables that the operator's file maps for that tenant. A missing one is an error, never another tenant's credential.

**Dependencies.** `openid-client` 6.9.1 runs the protocol, and `jose` 6.3.1 verifies tokens. Both are pinned, and only `apps/control-plane/src/auth` uses them. Local Studio and the demo do not load them. A test checks both facts.

## Consequences

- The operator needs a provider, Postgres 16, and a TLS proxy in front. AAO does not limit request rates; the proxy must.
- A role that the provider takes away stays until the next sign-in, for at most eight hours. To stop someone now, disable them.
- Sign-out ends the AAO session, not the session at the provider.
- Disabling an admin does not revoke the keys they created. Revoke those too.
- An expired key cannot start Runs, but Runs it already started continue. A revoked key also stops its waiting Runs.
- Someone who has never signed in is unknown to AAO and gets no approval link.
- Several control-plane processes may each send the same approval message. Only one decision counts.
- The runtime role needs `aao-postgres grant` again after every migration.
- Existing rows stay in the tenant `default`, which only local mode can use.
- Workers and the control plane hold the credentials of every tenant in memory. Tenants that must not share a process need separate installations.

## Alternatives rejected

- **Trusting identity headers from a proxy:** one wrong proxy setting would let anyone be anyone.
- **Signed sessions without a database row:** they could not be ended at once.
- **Row-level security alone, or query filters alone:** one mistake would be enough.
- **A database or schema per tenant:** stronger, but each needs its own migration and connections. An operator can still run separate installations.
- **Roles stored in AAO:** two places would decide, and leaving the company would not remove access.
- **Keys with the `viewer` role:** a key reads only the Runs it started, so a key that starts none could read nothing.
