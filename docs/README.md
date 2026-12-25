# Documentation

New here? Do the [quickstart](framework/quickstart.md), then read [Concepts](guides/concepts.md).

| I want to | Read |
| --- | --- |
| Run something in five minutes | [Quickstart](framework/quickstart.md) |
| Understand the words | [Concepts](guides/concepts.md) |
| Look up an export | [Public API](framework/public-api.md) |
| Use the command line | [CLI](framework/cli.md) |
| Review, correct, and approve | [Studio and approvals](guides/studio-walkthrough.md) |
| Approve outside Studio, or get notified | [Remote approvals](architecture/studio.md#remote-approvals) |
| Run several workers | [Postgres workers](engineering/local-development.md#run-several-workers-on-postgres) |
| Set up sign-in and tenants | [Hosted installation](guides/hosted-installation.md) |
| Try a real system | [Live pilots](#live-pilots) |
| Judge the security | [Security model](#security) |

## Live pilots

- [Account qualification with EspoCRM](guides/live-pilot-account-qualification.md)
- [Issue triage with GitHub](../examples/issue-triage/README.md#run-it-live)
- [Connect your own system](guides/integrate-real-provider.md)

The EspoCRM pilot [passed once](archive/sprints/sprint-42-completion.md), in Sprint 42, with synthetic data. The GitHub pilot has not run against a live repository yet.

## Security

- [Threat model](security/local-v1-threat-model.md) and [permission classes](security/permission-model.md)
- [How external writes are controlled](architecture/governed-external-execution.md)
- [Hosted sign-in and tenant isolation](decisions/ADR-052-hosted-auth-and-multi-tenancy.md)
- [Limitations](release/local-v1-limitations.md) and [how to report a problem](../SECURITY.md)

## Examples

| Example | Command |
| --- | --- |
| [Issue triage](../examples/issue-triage/README.md) | `pnpm studio:project examples/issue-triage` |
| [Account qualification](proofs/account-qualification.md) | `pnpm proof:account-qualification` |
| [Company research](proofs/company-research.md) | `pnpm proof:company-research` |
| [Document intelligence](proofs/document-intelligence.md) | `pnpm proof:document-intelligence` |
| [Operational request](proofs/operational-request.md) | `pnpm proof:operational-request` |
| [Approvals that survive a restart](proofs/durable-account-update.md) | `pnpm proof:durable-framework` |
| [A controlled external write](proofs/governed-crm-update.md) | `pnpm proof:external-execution` |
| [SDK only, from packed archives](../examples/sdk-consumer/README.md) | `pnpm sdk:consumer` |

## For contributors

[Architecture](../ARCHITECTURE.md) and its [reference pages](architecture/) · [Decisions](decisions/) · [Local development](engineering/local-development.md) · [Repository structure](engineering/repository-structure.md) · [Capabilities](capabilities.md) · [Release documents](release/README.md) · [Roadmap](roadmap/flagship-v1.md)

[The archive](archive/README.md) holds records of past sprints. It describes the project as it was, not as it is.
