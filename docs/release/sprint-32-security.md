# Sprint 32 dependency security review

Status: in progress; this record is not an advisory clearance or publication authorization.

The fresh Sprint 31 **workspace** `pnpm audit --json` on 2026-12-03 reported 56 advisory records: 3 critical, 12 high, 32 moderate, and 9 low. These include development tools and transitive dependencies; the count is not the independently installed SDK runtime closure. The initial Sprint 31 report of 22 package-level findings is historical. A final audit of both npm and pnpm installed candidates is required before publication.

After the MCP SDK 1.32.0 update, the same workspace audit reports 50 advisory records (42 unique GHSA identifiers): 3 critical, 8 high, 30 moderate, and 9 low. No MCP SDK advisory remains in that workspace report. Zod remains high. This is a package-level count and is not an SDK release verdict.

| Advisory | Package and affected versions | Reachability and prerequisites | Remediation and residual risk |
| --- | --- | --- | --- |
| [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | Zod `<4.6.6`; AAO uses Zod 3 directly and through SDK packages | Unbounded invalid arrays can exhaust memory during validation. The new CLI caps manifest, Workflow, and input files before parsing, but the SDK can receive host or provider data beyond those file limits. Full SDK reachability remains open. | Zod 4.6.6 is patched, but a major migration of canonical schemas has not been qualified. This remains a release blocker until migrated or proven bounded across supported execution paths. |
| [GHSA-22jm-h49p-29qw](https://github.com/advisories/GHSA-22jm-h49p-29qw) | MCP SDK `>=1.24.0 <1.32.0`; direct `@aao/mcp-connector` dependency was 1.30.0 | Requires an HTTP server sharing experimental `taskStore` across clients. AAO's supported connector uses local stdio sessions and does not configure task stores. Source search found no `taskStore` in AAO source. | Direct dependency updated to 1.32.0. Adapter and independent consumer qualification remain required. |

Other current workspace advisories include MCP SDK, `undici`, Hono, `vite`, `vitest`, `tinypool`, `cross-spawn`, and `fast-uri`. Each unique advisory still requires installed-closure classification and final reachability evidence. In particular, the critical workspace records must not be conflated with published SDK runtime risk. No `npm audit fix --force` was used.

Node lifecycle source: [Node release schedule](https://github.com/nodejs/Release). Node 20 is end of life; Node 22 and 24 are supported LTS lines as of this review. The repository has begun Node 22 qualification. Node 24 is not claimed supported by this candidate.
