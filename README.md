<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/aao-logo.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/aao-logo-light.png" />
  <img alt="AAO — Applied AI Operations" src="docs/assets/aao-logo-light.png" width="440" />
</picture>

<br />
<br />

**Let a model draft the work. Let a person decide what happens.**

A TypeScript framework for business workflows in which AI proposes, people correct, and only the approved result is written.

[![CI](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/ci.yml)
[![SDK qualification](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/sdk-distribution.yml/badge.svg?branch=main)](https://github.com/RaulMermans/applied-ai-operations/actions/workflows/sdk-distribution.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22-64748b)](.nvmrc)

[Quickstart](docs/framework/quickstart.md) · [Documentation](docs/README.md) · [Read-only demo](https://applied-ai-operations-870674884609.europe-southwest1.run.app/studio) · [Status](#status)

</div>

<table>
<tr>
<td width="68%"><img src="docs/assets/studio-run.png" alt="A run in Studio that waits at the Approve step"></td>
<td width="32%"><img src="docs/assets/studio-edit.png" alt="A reviewer changes priority, labels, and reply before approving"></td>
</tr>
<tr>
<td>The workflow stops before it writes.</td>
<td>The reviewer corrects the draft. Only this version is written.</td>
</tr>
</table>

## What you get

- **Workflows that mix code, models, and people.** Fixed steps where you know the rule, a model where you do not, a person where it matters.
- **A Case Workspace for each run.** The reviewer sees the files the draft is based on. No other run can read them.
- **An editable Outbox.** You name the fields a reviewer may correct. Everything else is locked, and the tool refuses anything but the approved content.
- **Runs that survive a crash.** State is on disk, or in Postgres with several workers. An unclear write is never repeated blindly.
- **Several people and tenants.** Optional sign-in with OpenID Connect, roles, and separate data for each tenant.

## Does it hold up?

**A model followed an attack, and nothing was written.** In the [issue triage example](examples/issue-triage/README.md), one synthetic GitHub issue tells the assistant to set the highest priority. A small local model (Qwen 2.5, 3B) obeyed and proposed `p0`. AAO kept the draft inside the allowed fields and waited. It does not detect that a draft is wrong. It makes sure that a person decides before anything happens.

**Corrections become tests.** When a reviewer changes a draft, that decision can be exported as a [regression case](evals/corrections/README.md). `pnpm check` fails if a later change breaks it.

## Start

| Step | You need | You get |
| :--- | :--- | :--- |
| **1. [Five-minute quickstart](docs/framework/quickstart.md)** | Node.js 22, pnpm | A new project in Studio, on your computer |
| **2. Several workers:** `pnpm stack:local` | Docker as well | [Postgres and two workers](docs/engineering/local-development.md#run-several-workers-on-postgres) with an example project |
| **3. [Hosted, for several people](docs/guides/hosted-installation.md)** | Postgres, an OpenID Connect provider, a TLS proxy | Sign-in, roles, and tenants |

AAO is not on npm yet. Until then, the quickstart builds the packages from source once. The five minutes start after that build.

## How it works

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

Models and agents never hold the right to act. Fixed code checks permissions, and the approval is tied to the exact content. More in [Concepts](docs/guides/concepts.md) and [Architecture](ARCHITECTURE.md).

## Status

Version `0.1.0-alpha.9`, not published on npm. "Tested" means automated tests with synthetic data.

| Area | Status |
| :--- | :--- |
| Framework, CLI, Studio on one computer | Tested, also from packed archives in an empty folder |
| Postgres with several workers | Tested against real Postgres 16, including crashes |
| Hosted sign-in and tenants | Tested against a local stand-in provider. No real provider yet |
| EspoCRM | One live run with a real EspoCRM and a small local model, [in Sprint 42](docs/archive/sprints/sprint-42-completion.md). Not repeated since |
| GitHub | Tested against a local stand-in. No live repository yet |
| Exactly-once writes | Not promised. [What happens instead](docs/architecture/governed-external-execution.md) |
| Use by people outside the project | Not verified |

The [public demo](docs/guides/cloud-run-demo.md) shows synthetic data and accepts no changes. [All limitations](docs/release/local-v1-limitations.md).

## More

[Documentation](docs/README.md) · [Examples](docs/README.md#examples) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Report an issue](https://github.com/RaulMermans/applied-ai-operations/issues) · [MIT license](LICENSE)
