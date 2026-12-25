<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/aao-logo.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/aao-logo-light.png" />
  <img alt="AAO — Applied AI Operations" src="docs/assets/aao-logo-light.png" width="440" />
</picture>

<br />
<br />

**Build AI workflows. Keep control of every action.**

Local-first infrastructure for durable, governed AI operations.

[![CI](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/ci.yml)
[![GitHub alpha](https://img.shields.io/badge/GitHub%20alpha-0.1.0--alpha.9-5865a6)](https://github.com/RaulMermans/applied-ai-operations/releases/tag/v0.1.0-alpha.9)
[![SDK qualification](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/sdk-distribution.yml/badge.svg?branch=main)](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/sdk-distribution.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22-64748b)](.nvmrc)

[Open the read-only Studio demo](https://applied-ai-operations-870674884609.europe-southwest1.run.app/studio) · [Quickstart](#quickstart) · [Studio](#studio) · [Cloud Run demo guide](docs/guides/cloud-run-demo.md) · [Architecture](#architecture) · [Examples](#examples) · [Documentation](#documentation)

</div>

![AAO Studio — interactive workflow architecture](docs/release/studio-39/07-workflow-architecture-1440.png)

> **Workflows control structure. Models propose. Tools perform capabilities. Policies control authority.**

AAO is a TypeScript framework for developers integrating AI into business operations where execution must remain predictable, inspectable and governed. Define a workflow, register trusted capabilities, pause for human approval, and resume the operation without giving a model independent authority to act.

## Three surfaces. One runtime.

| SDK | CLI | Studio |
| :--- | :--- | :--- |
| **Build** | **Execute** | **Operate** |
| Define and compile workflows; embed the runtime in your application. | Initialize projects, validate configuration, start and resume runs. | Explore graphs, review approvals, inspect evidence and evaluations. |
| [Framework guide](docs/framework/quickstart.md) | [CLI reference](docs/framework/cli.md) | [Studio installation](docs/release/studio-installation.md) |

Studio is optional. The SDK and CLI do not require a web interface.

## Architecture

```mermaid
flowchart LR
    A["Business request"] --> B["Compiled workflow"]
    B --> C["Runtime"]
    C --> D["Model / agent proposes"]
    D --> E["Validation + governance"]
    E --> F{"Approval required?"}
    F -->|Yes| G["Durable waitpoint"]
    G -->|Eligible reviewer approves| H["Admitted tool"]
    F -->|No, permitted operation| H
    G -->|Rejected| I["Stop"]
    H --> J["Outcome + evidence"]
    C -.-> K["Trace / audit / evaluation"]
    J -.-> K
    K -.-> L["Studio"]
```

*Conceptual execution path. External side effects require explicit host admission, durability and exact human approval.*

- **Durable execution:** persist runs, approval decisions and recovery state across process restarts.
- **Governed tools:** deterministic authorization, host-owned identities and proposal-bound approvals.
- **Controlled external effects:** persist intent, verify provider outcomes and refuse blind replay of ambiguous actions.
- **Evidence:** inspect canonical traces, audit records, evaluation verdicts and recovery state.

The visual graph is a projection of the compiled plan, never an execution source. [Architecture reference](ARCHITECTURE.md).

## Quickstart

Use Node.js `>=22.23.4 <23`. To try the compiled alpha without building the monorepo, download **aao-0.1.0-alpha.9.zip** and **SHA256SUMS** from the [GitHub prerelease](https://github.com/RaulMermans/applied-ai-operations/releases/tag/v0.1.0-alpha.9) into an empty directory. On Linux, run:

```bash
sha256sum -c SHA256SUMS
unzip -q aao-0.1.0-alpha.9.zip
npm init -y
npm install --ignore-scripts ./public-npm/*.tgz
node examples/lookup.mts
node examples/approval.mts
npx --no-install aao workflow validate examples/workflow.json
npx --no-install aao studio --demo --port 4000
```

The lookup example allows the analyst and denies the outsider. The approval example rejects self-approval and creates one local draft after an eligible reviewer approves. Studio prints the loopback URL and a local session token. Public npm installation by package name is pending.

### Run from source

Use pnpm `10.26.0` for the workspace.

```bash
git clone https://github.com/RaulMermans/applied-ai-operations.git
cd applied-ai-operations
pnpm install --frozen-lockfile
pnpm build
pnpm sdk:pack
pnpm proof:account-qualification
pnpm aao workflow validate examples/sdk-consumer/workflow.json
```

The example uses a fixture CRM and scripted model. No live credentials are needed.

The [TypeScript account lookup example](examples/sdk-consumer/read-only.ts) defines a fixture-backed tool, compiles its workflow and checks the result. The CLI validation above reads the matching workflow definition.

### Open Studio from source

```bash
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```

Open [localhost:4000/studio](http://127.0.0.1:4000/studio) and use the process-issued token printed to the terminal. Do not put tokens in URLs or commit them.

[SDK installation](docs/release/sdk-installation.md) · [Independent Studio installation](docs/release/studio-installation.md) · [Local V1 guide](docs/guides/getting-started-local-v1.md)

## Studio

Explore the same canonical workflow through three perspectives: **Architecture**, **Execution** and **Governance**. Inspect the current waitpoint, exact approval proposal and actual external outcome.

<table>
<tr>
<td width="50%"><strong>Execution</strong><br><img src="docs/release/studio-39/14-execution-waiting-1440.png" alt="Run Inspector waiting for approval"></td>
<td width="50%"><strong>Governance</strong><br><img src="docs/release/studio-39/15-governance-waiting-1440.png" alt="Governance view of the workflow"></td>
</tr>
<tr>
<td><strong>Approval review</strong><br><img src="docs/release/studio-39/08-approval-review-1440.png" alt="Exact proposal review"></td>
<td><strong>Evaluation Lab</strong><br><img src="docs/release/studio-39/05-evaluation-lab-1440.png" alt="Evaluation suite and case results"></td>
</tr>
</table>

Screenshots are from the local fixture demonstration. They do not establish live-provider verification.

## Hosted Studio demonstration

[Open the public Studio demo](https://applied-ai-operations-870674884609.europe-southwest1.run.app/studio). Select **Workflows → Operational request** and switch between Architecture, Execution and Governance. Under **Runs**, open `run.arbor.ops.002` to see a request waiting for approval. **Evaluations → Runtime foundation** shows the approved offline baseline.

The Google Cloud Run service serves synthetic fixtures. Visitors have inspection access. The service rejects requests to start runs, resolve approvals or execute evaluations.

[Cloud Run deployment and validation guide](docs/guides/cloud-run-demo.md) · [Container smoke test](.github/workflows/cloud-demo.yml)

## Examples

| Workflow | Reproducible proof |
| :--- | :--- |
| Company research | `pnpm proof:company-research` |
| Document intelligence | `pnpm proof:document-intelligence` |
| Operational request | `pnpm proof:operational-request` |
| Persistent approvals | `pnpm proof:durable-framework` |
| Governed external execution | `pnpm proof:external-execution` |
| Account qualification (fixtures) | `pnpm proof:account-qualification` |
| Human corrections gate | `pnpm eval:corrections` |

## Release status and boundaries

AAO 0.1.0-alpha.9 is a local-first developer alpha. Automated fixture proofs, installed-artifact qualification, live-provider evidence and independent human adoption are distinct.

| Area | Scope |
| :--- | :--- |
| SDK and Studio | Compiled GitHub release archives; public npm installation pending |
| External actions | Explicit host admission and approval; no universal exactly-once guarantee |
| Persistence | Local files with one writer by default; optional Postgres backend for several workers ([how to run it](docs/engineering/local-development.md#run-several-workers-on-postgres)) |
| Several people and tenants | Optional hosted mode with OpenID Connect, roles, and tenant isolation, tested against a local provider double only ([guide](docs/guides/hosted-installation.md)) |
| Live CRM and Ollama | Integration implemented; live proof not yet verified |
| Human adoption | Independent human onboarding not yet verified |
| Studio | Inspection and governed operation, not visual workflow editing |

Run `pnpm check`, `pnpm release:verify:sdk`, `pnpm release:verify:security`, `pnpm proof:studio-install` and `pnpm release:verify:studio-security` to qualify the current committed candidate. Studio frontend security evidence is currently limited; signature detection alone does not establish a complete bundled-dependency audit.

[Known limitations](docs/release/local-v1-limitations.md) · [Capability inventory](docs/capabilities.md) · [Alpha changelog](docs/release/alpha-9.md)

## Documentation

[Architecture](ARCHITECTURE.md) · [Framework](docs/framework/quickstart.md) · [CLI](docs/framework/cli.md) · [Studio](docs/release/studio-installation.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

---

<div align="center">

**Applied AI Operations** — MIT licensed.

[License](LICENSE) · [Report an issue](https://github.com/RaulMermans/applied-ai-operations/issues)

</div>
