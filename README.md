<div align="center">

# Applied AI Operations

**Local product candidate:** SDK `0.1.0-alpha.9` plus optional Studio. Not published to npm. Live EspoCRM/Ollama and independent human onboarding are **not verified** in the default environment. Automated packed-tarball Studio install and fixture consumer journey are separate from human adoption.

**Governed AI workflows that a model can't talk its way out of.**

</div>

AAO is local-first developer infrastructure for **governed business workflows**. It is three complementary surfaces:

| Surface | Use it to |
| --- | --- |
| **SDK** (`@aao/framework`) | Define, compile, and embed workflows in your host |
| **CLI** (`aao`) | Init, doctor, run, resume, inspect, evaluate |
| **Studio** (optional) | See the compiled graph, Approvals, evidence, and evaluations |

AAO is not a no-code editor, chatbot platform, agent marketplace, or hosted SaaS. Workflows own structure and side-effect gates. Models may propose. Deterministic AAO software owns validation, permissions, Approval, state transitions, and whether a Tool runs.

> Workflows control the operation. Agents handle uncertainty. Tools perform capabilities. Policies control authority.

## Who should use it

Teams that need a model **inside** an operation without giving that model authority. If you want an autonomous agent loop with unrestricted tools, this is the wrong product.

## Architecture (short)

```text
Business request → compiled Workflow plan → Runtime
                      │
                      ├─ model / agent (bounded, cannot authorize)
                      ├─ Tool Runtime (Authorization first)
                      ├─ Approval waitpoint (exact fingerprint)
                      └─ Trace · Audit · Eval
```

Canonical contracts live in `@aao/contracts`. The visual Studio graph is a **presentation** of the compiled plan. Layout never executes a workflow and never changes its fingerprint. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Quickstart — SDK / source

**Requirements:** Node `>=22.23.4 <23` and pnpm `10.26.0`.

```sh
git clone https://github.com/RaulMermans/applied-ai-operations.git
cd applied-ai-operations
pnpm install --frozen-lockfile
pnpm build
pnpm check
```

Packed local SDK (not a public registry):

```sh
pnpm sdk:pack
# then, outside this repo:
npm install /absolute/path/to/docs/release/out/sdk/*.tgz
npx aao init my-op && cd my-op
```

Details: [SDK installation](docs/release/sdk-installation.md) · [Getting started](docs/guides/getting-started-local-v1.md) · [CLI](docs/framework/cli.md)

## Quickstart — Studio

Studio is optional. An SDK-only install exits `AAO_STUDIO_UNAVAILABLE`.

From this repository:

```sh
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```

From packed tarballs, outside the monorepo: [independent Studio installation](docs/release/studio-installation.md).

Open `http://127.0.0.1:4000/studio` and paste a process-issued token from stdout. Architecture, Execution, and Governance share one compiled plan. **Fit all** contains the whole graph (no 20% scale floor). Run Inspector focuses the current waitpoint; **Fit all** returns to the overview.

![Workflow Explorer](docs/release/studio-39/07-workflow-architecture-1440.png)

## What is supported

- Deterministic, model, tool, approval, and bounded-agent nodes
- Host-attested identity; self-approval forbidden
- Host-gated `external_side_effect` with fingerprint-bound Approval
- File durability, CLI resume, Studio inspect/approve/resume
- Offline evaluation against an approved baseline
- Optional EspoCRM Tools behind a host-injected provider

## Honest limitations

- Packages are **not** on public npm. `@aao` scope ownership is unverified.
- Live EspoCRM + Ollama: `SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED` here.
- Independent human adoption is **not yet verified**.
- Studio does not edit workflows.
- Unresolved external outcomes are not retried from Studio.

[Limitations](docs/release/local-v1-limitations.md) · [Capabilities](docs/capabilities.md) · [Sprint 39 changelog](docs/release/sprint-39-changelog.md)

## Proofs (offline)

| Proof | Command |
| --- | --- |
| Company research | `pnpm proof:company-research` |
| Document intelligence | `pnpm proof:document-intelligence` |
| Operational request | `pnpm proof:operational-request` |
| Account qualification (fixture CRM) | `pnpm proof:account-qualification` |
| Independent Studio install + automated fixture journey | `pnpm proof:studio-install` |
| Studio distribution security (SDK + control-plane + bundled frontend) | `pnpm release:verify:studio-security` |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Raul Mermans
