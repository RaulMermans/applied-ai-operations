# SDK distribution contract

The current local candidate identity is `0.1.0-alpha.9` because the Framework CLI Studio resolver and operator message changed, and optional Studio archives are packed beside the SDK. `0.1.0-alpha.8` remains the Sprint 35–38 EspoCRM/Studio-product candidate. `0.1.0-alpha.7` remains the Sprint 34 governed-execution candidate. `0.1.0-alpha.6` remains the Sprint 33 durability candidate. See [ADR-042](../decisions/ADR-042-governed-external-execution.md), [ADR-041](../decisions/ADR-041-framework-durability-composition.md), [ADR-040](../decisions/ADR-040-proposed-zod-isolation-exception.md), and the [Sprint 34 record](../archive/sprints/sprint-34-completion.md).

Sprint 32A's local candidate identity is `0.1.0-alpha.3` because dependency and validation changes alter the archives. Its security verdict remains blocked by Zod 3. That record is historical.

Sprint 32 candidate artifacts use a new synchronized identity, `0.1.0-alpha.2`, and add the `@aao/framework/project` subpath plus installed CLI project commands. The Sprint 31 `0.1.0-alpha.1` qualification below remains historical. The Node 22 contract and dependency review are recorded in [ADR-038](../decisions/ADR-038-project-host-and-execution-cli.md) and [security review](../archive/security/sprint-32-security.md). The new candidate remains unqualified until the committed release verifier and independent consumers pass.

Sprint 31 release candidate version: `0.1.0-alpha.1`. The only supported application API is `@aao/framework` (root and `/conformance`). The `aao` binary is in that package. Dependencies below are shipped because Node must resolve them; their root exports are implementation interfaces, not independently promised SDK APIs.

The repository manifests stay `private: true` at `0.0.0` with `workspace:*` for source development. `scripts/sdk-package.mjs` stages compiled output, rewrites internal dependencies to the synchronized prerelease version, removes `private`, rewrites declaration exports from `src` to `dist`, and packs from isolated temporary directories. It never changes source manifests during packaging. The release manifest binds SHA-256 hashes to one Git commit. No public registry operation occurs.

## Package manifest

The generated `docs/release/out/sdk/manifest.json` is the machine-readable graph and archive inventory for each run. This table is the release eligibility policy. All 18 packages are required by `@aao/framework`; no cycle exists in the current workspace dependency graph.

| Package | Purpose | Visibility | Direct AAO dependencies | Staged exports | Eligible |
| --- | --- | --- | --- | --- | --- |
| `@aao/framework` | Developer façade and CLI | Public API | adapters, agent-runtime, approval, authorization, contracts, durability, evaluation, governance, mcp-connector, model-runtime, observability, operator-inspection, runtime, tool-runtime, workflow-dsl | `.`, `./conformance`, `./package.json`; `aao` bin | Yes |
| `@aao/adapters` | Adapter envelope and conformance contracts | Internal dependency | contracts | `.` | Yes |
| `@aao/agent-runtime` | Bounded agent node support | Internal dependency | contracts, model-runtime, runtime | `.` | Yes |
| `@aao/approval` | Approval engine | Internal dependency | contracts, runtime, governance | `.` | Yes |
| `@aao/authorization` | Permission evaluation | Internal dependency | contracts, governance | `.` | Yes |
| `@aao/capability-packs` | Pack contracts used by inspection | Internal dependency | contracts | `.`, `./package.json` | Yes |
| `@aao/config` | Company configuration contracts | Internal dependency | contracts | `.` | Yes |
| `@aao/contracts` | Canonical domain schemas | Internal dependency | none | `.` | Yes |
| `@aao/durability` | Checkpoints, recovery, file store | Internal dependency; Framework re-exports `createFileDurabilityStore` | approval, contracts, runtime, workflow-dsl | `.` | Yes |
| `@aao/evaluation` | Evaluation and conformance runtime | Internal dependency | adapters, contracts, observability | `.` | Yes |
| `@aao/governance` | Governance registry | Internal dependency | contracts | `.` | Yes |
| `@aao/mcp-connector` | MCP adapter and conformance support | Internal dependency | adapters, contracts, tool-runtime | `.`, `./conformance` | Yes |
| `@aao/model-runtime` | Model registry and optional Vercel AI SDK adapter | Internal dependency | adapters, contracts, runtime | `.`, `./vercel-ai`, `./vercel-ai/conformance` | Yes |
| `@aao/observability` | Trace and audit projection | Internal dependency | contracts | `.` | Yes |
| `@aao/operator-inspection` | Read-only inspection projection | Internal dependency | capability-packs, config, contracts, observability, workflow-dsl | `.`, `./package.json` | Yes |
| `@aao/runtime` | Canonical workflow execution | Internal dependency | contracts, workflow-dsl | `.` | Yes |
| `@aao/tool-runtime` | Tool registration and safety gate | Internal dependency | authorization, contracts, runtime | `.` | Yes |
| `@aao/workflow-dsl` | Workflow parsing and compilation | Internal dependency | contracts | `.` | Yes |

The `@aao/model-runtime` package pins `ai@6.0.0` as a runtime dependency. AI SDK 6 declares Node 18+ support, and AAO's adapter and conformance tests pass on Node 20. The previous AI SDK 7 dependency declared Node 22+ and failed the strict independent Node 20 install. The provider adapter remains behind `@aao/model-runtime/vercel-ai`; the Framework root exports AAO-owned ports, not provider types. Live provider inference remains unverified.

The MCP connector includes one explicit runtime asset, `conformance/server.mjs`, for its conformance subject. Archive inspection allows that path only for that package. All other staged files are limited to JavaScript, declarations, metadata, README, and LICENSE. Every archive is checked for unexpected paths, links, bounded high-confidence secret patterns, declared dependency versions, and export targets.

## Excluded packages

`@aao/toolbox`, `@aao/integration-public-web`, `@aao/integration-documents`, and `@aao/integration-espocrm` remain optional source integrations outside the Framework archive closure. `@aao/durability` is an internal SDK dependency as of `0.1.0-alpha.6`; its host API stays non-public except `createFileDurabilityStore` and inspection types on `@aao/framework`. Sprint 35 does not add EspoCRM to the Framework closure; it may be packed independently. Apps, examples, benchmarks, substrate spikes, and the local Control Plane remain development or proof packages.

The staged packages have no `workspace:`, `link:`, or `file:` dependency references. Runtime dependencies are carried in `dependencies`. Package declarations resolve from `dist` in an external TypeScript project. The consumer harness verifies npm and pnpm registry-style resolution from packed tarballs in disposable loopback registries.

## Namespace prerequisite

On 2026-11-30, a read-only `npm view @aao/framework version --registry=https://registry.npmjs.org` returned E404. That does not establish control of the `@aao` npm scope. The package names stay logical until the publisher verifies scope membership and publish rights. This qualification does not publish, register a scope, create tags, or use credentials.
