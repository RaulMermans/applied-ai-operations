# Sprint 32B workspace advisory inventory

This inventory does not replace [Sprint 32A's workspace snapshot](dependency-security-inventory-32a.md). Canonical schemas remain on Zod 3.25.76, so `GHSA-mrhx-c7xc-m3w5` is still present in the development workspace and in any installed SDK closure built from this branch.

| Advisory | Package | Severity | 32B decision |
| --- | --- | --- | --- |
| GHSA-mrhx-c7xc-m3w5 | zod `<4.6.6` | high | **Blocked.** Option A exhausted: patched 4.6.6/4.6.7 v4, mini, and core all add `__zod_globalConfig` and `__zod_globalRegistry`. Option B requires maintainer approval of [ADR-040](../../decisions/ADR-040-proposed-zod-isolation-exception.md). Zod 3 compatibility subpath is not remediation. Collection bounds mitigate some untrusted arrays; they do not close the advisory. |
| GHSA-866g-f22w-33x8 | provider-utils | high | Remains absent from the 32A/32B workspace path after AI SDK 6.0.220. Installed-closure verification is still required after any pack. |
| GHSA-22jm-h49p-29qw | MCP SDK | high | Remains absent with MCP SDK 1.32.0. Installed-closure verification is still required after any pack. |

Workspace critical/high findings in Vite, undici, tinypool, and similar development tools are still development or optional-integration findings until their distribution reachability is established. A clean SDK audit would not make the whole workspace secure.

Installed npm and pnpm runtime audits are produced by `pnpm release:verify:security` under ignored `docs/release/out/sdk-security/`. Until ADR-040 is accepted and Zod is migrated, that gate is expected to return `SDK_SECURITY_BLOCKED`.
