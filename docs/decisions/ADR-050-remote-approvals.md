# ADR-050: Remote approvals

Status: accepted (Sprint 42)

## Context

A reviewer could only decide in Studio, which binds loopback. A reviewer who is not at that machine could not act. Exposing Studio would publish inspection, sessions, and execution to solve a much smaller problem.

## Decision

**A second, small listener.** Studio stays loopback-only. When configured, the control plane starts another HTTP server on its own loopback port. It serves one static page, its script and style, and two POST routes. It has no session, no cookie, and no inspection route. The operator puts a tunnel or reverse proxy in front of this port only. It is off by default, and the hosted demonstration never registers it.

**A link authenticates; Governance decides.** Every remote decision calls `operations.resolveApproval`, the same function Studio uses. Reviewer eligibility, the ban on self-approval, the subject check, and the atomic decision are not repeated or relaxed anywhere else.

**The token.** HMAC-SHA256 over a random ID, Run, Approval, reviewer, payload digest, action, channel, issue time, and expiry. The payload digest is the Approval fingerprint, which already covers the Run, Node, state revision, and exact payload. The signature is compared in constant time before anything in the token is read. Links last 60 minutes by default and 24 hours at most.

**Single use, on disk.** The token ID is written with exclusive file creation before the decision. A crash between the two costs the link, never a second decision. Studio can send fresh links.

**Opening a link decides nothing.** Mail and chat clients open links on their own. The page shows the change and waits for a button press. The token sits in the URL fragment, which browsers do not send, and the page removes it from the address bar.

**Edits stay in Studio.** A remote reviewer approves the exact proposal or rejects it with a reason. The message links to Studio for a correction.

**Outbound.** One request per waiting Approval goes to one configured webhook. The generic format is JSON signed with a second secret, because its receiver must not be able to forge tokens. The Slack format is a Block Kit message for an incoming webhook, with link buttons and plain text only. A failed delivery is recorded and never affects the Run.

| Response | Meaning |
| --- | --- |
| 401 | Forged, altered, or malformed token |
| 410 | Expired |
| 403 | Wrong reviewer, the requester, or wrong host or origin |
| 409 | Already used, already decided, or the proposal no longer matches |
| 422 | Rejection without a reason |

The Approval record and Audit hold the channel (`studio`, `remote-link`, or `remote-webhook`). The record also holds the token ID, method, and validity. No token, secret, or webhook address is stored or shown.

## Consequences

- A link proves possession, not identity. Anyone who holds a valid link can decide as the named reviewer until it is used or expires. The channel that carries it must be private to that reviewer. Hosted mode closes this with sign-in at the page ([ADR-052](ADR-052-hosted-auth-and-multi-tenancy.md)). In local mode it still applies.
- One reviewer per project, as today.
- Refused tokens are not written to Audit. Anyone can produce them, and they would let a stranger grow the chain. A refusal by Governance is written.
- There is no rate limit in the listener. A token cannot be guessed, and requests are bounded in size. A public proxy should still limit requests.
- One failed delivery is not retried automatically. The requester sends it again.
- One request that cannot be sent does not hold back the others, and in hosted mode each tenant has its own turn (corrected in Sprint 47).

## Alternatives rejected

- Making Studio reachable: too much authority for the purpose.
- Slack interactive callbacks: they need a public Slack app and a signing secret per workspace, and they act on one click.
- A database for tokens: one file per used link is enough for one writer.
