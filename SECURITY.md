# Security Policy

AAO is pre-release software. Security fixes go to the `main` branch only.

## Reporting a vulnerability

Do **not** open a public issue. Report the vulnerability privately through GitHub instead: open the **Security** tab and choose **Report a vulnerability**.

Include the affected package, steps to reproduce, and the impact. We aim to acknowledge reports within 7 days.

Bypasses of the authorization, approval, or Tool permission boundaries are in scope and get priority. See [docs/security/permission-model.md](docs/security/permission-model.md), the [Local V1 threat model](docs/security/local-v1-threat-model.md), and [limitations](docs/release/local-v1-limitations.md).

The executable security suite is `pnpm proof:security-hardening` (also part of `pnpm test` and Local V1 release verification). Case count is defined by `SECURITY_CASES` in `examples/security-hardening`, including Sprint 29C original-requester ownership and Audit coverage.

SDK dependency security is a separate network-dependent release decision: first run the clean-commit `pnpm release:verify:sdk`, then `pnpm release:verify:security`. Optional Studio distribution (installed control-plane plus bundled frontend assets) is `pnpm release:verify:studio-security`. Both fail closed on missing or stale installed-runtime audit evidence and unresolved advisories. Canonical schemas use patched Zod 4.6.7 under [ADR-040](docs/decisions/ADR-040-proposed-zod-isolation-exception.md). Technical qualification does not authorize publication; only a current installed-runtime audit can pass the security gate.
