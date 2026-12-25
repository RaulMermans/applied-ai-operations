# Getting started with AAO Local V1

This guide is for working in the source repository. If you want to build your own project, use the [quickstart](../framework/quickstart.md) instead. Everything here is simulated and offline: no API keys, hosted models, databases, Docker, or identity providers.

## What AAO is

AAO is a TypeScript runtime for **governed business workflows**. Workflows own the operation. Models may propose. Deterministic AAO code owns validation, permissions, human Approval, state transitions, and whether any Tool runs.

> Workflows control the operation. Agents handle uncertainty. Tools perform capabilities. Policies control authority.

## Who should use it

Teams that need AI inside an operation **without** giving a model the authority to act. If you want an autonomous agent loop with unrestricted tools, AAO is the wrong product.

## What problem it solves

A model SDK will call a provider. An agent framework will loop until the model stops. Neither, by itself, proves that:

- the acting principal was attested by the host;
- the Tool was authorized before its handler ran;
- a human approved the **exact** proposal;
- an unauthorized caller caused **zero** handler executions;
- the evidence you inspect is canonical Runtime/Trace/Audit data, not a reconstructed story.

## What the Framework is responsible for

`@aao/framework` validates canonical contracts (`defineWorkflow`, `defineTool`, `defineGovernance`, …), compiles Workflows, and executes them through existing AAO Core (Runtime, Tool Runtime, Governance, Authorization, Approval). Identity comes only from the host's `principalForRun` (or, for company proofs, the hardened `trustedIdentity` path).

## What remains with the host

- Authentication and session mapping (`principalForRun` or minted `AttestedActor`s).
- Registering Tools, model adapters, and integration providers.
- Durable storage roots: `createFileDurabilityStore({ root })` on `createAAO({ durability })`, or omit durability for in-memory execution.
- Any real network, CRM, or ERP system. An external write needs a Tool you register, the switch in `externalExecution`, and an approval.

Base `createAAO()` is **not** an authentication provider. The Sprint 29 company-host hardening does not automatically apply to every `createAAO()` app.

## Supported versions

- Node.js `>=22.23.4 <23.0.0` (see `.nvmrc`)
- pnpm `10.26.0` (`packageManager` in the root `package.json`)

## Installation (source distribution)

AAO is not on npm. You can work in this checkout, as below, or install packed archives into your own project ([SDK installation](../release/sdk-installation.md)).

```sh
git clone https://github.com/RaulMermans/applied-ai-operations.git
cd applied-ai-operations
nvm use   # Node 22
pnpm install --frozen-lockfile
pnpm build
```

Verify the repository:

```sh
pnpm check
```

That runs typecheck, lint, the link check of the documentation, tests, the Foundation and corrections Eval gates, and adapter conformance.

## First Workflow (golden path)

The golden path lives in `examples/release-consumer` and uses deterministic local fixtures:

```text
Developer Request
       │
       ▼
Define Workflow
       │
       ▼
Register Capabilities
       │
       ▼
Configure Governance
       │
       ▼
Prepare Workflow
       │
       ▼
Run
       │
       ▼
Inspect Evidence
       │
       ▼
Evaluate
```

Run it:

```sh
pnpm --filter @aao/example-release-consumer proof
```

Or copy the Framework-only example in [docs/framework/quickstart.md](../framework/quickstart.md). The first example is **offline/simulated**.

### Tool registration and Governance

Register Tools with `defineTool` and pass them to `createAAO({ tools })`. Governance is `defineGovernance` (actors, roles, bindings, deny policies). Authorization is evaluated inside `executeTool`. An unauthorized principal produces `TOOL_AUTHORIZATION_DENIED` and **zero** handler calls.

### Model integration

Optional. Register `defineModelAdapter` plus a binding and a model policy. Local V1 examples use in-process fake adapters. Do not treat those latencies as provider inference.

### Human Approval

An `approval` node waits. Only an eligible human principal may `approve`. Self-approval is refused. Whether a waiting Run survives a restart depends on the host. With `durability` it does, and `resume` continues it in a new process. Without it, Runs and Approvals are in memory, and a waiting Run ends with the process.

A reviewer can also correct the fields that the Workflow lists, and only the corrected version runs. [Concepts](concepts.md#outbox) explains the Outbox.

### Evaluation

```sh
pnpm eval:ci
pnpm eval:corrections
pnpm eval:adapters
```

All are offline. `pnpm eval:ci` is the Foundation gate against the approved baseline. `pnpm eval:corrections` replays decisions in which a reviewer corrected a draft.

### Inspection on the command line

```sh
pnpm proof:operator-inspection
pnpm aao inspect overview
```

### AAO Studio (optional)

Studio is not part of the Framework SDK. From this repository:

```sh
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```

Paste a process-issued token. An installed SDK-only tree returns `AAO_STUDIO_UNAVAILABLE`. Packed optional packages: [Studio installation](../release/studio-installation.md).

With `--demo`, Studio shows synthetic data and accepts no changes. `NOT_VERIFIED` pack bindings are expected until the host supplies trusted registration evidence.

## Capability Packs

See [Using Capability Packs](./use-capability-packs.md). The adoption path is: choose company → choose pack → inspect requirements → configure trusted capabilities → verify compatibility against **actual registrations** → execute the existing Workflow → inspect → evaluate. No Workflow forks.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `pnpm` refuses the Node version | Use Node 22 (`nvm use`); engines are `>=22.23.4 <23.0.0` |
| `@aao/framework` cannot be installed from npm | Expected. AAO is not published. Use the [quickstart](../framework/quickstart.md) |
| A pack shows `NOT_VERIFIED` | Demo source has no trusted proof-registration evidence. That is not a Runtime failure |
| A waiting Run is gone after a restart | The host has no `durability` store |
| Handler ran on a denied principal | File a security report; that would be a product defect |

## Security limitations

Read [SECURITY.md](../../SECURITY.md) and [Local V1 limitations](../release/local-v1-limitations.md). AAO does not protect against a compromised host, and it does not promise exactly-once external effects.

## Other commands

```sh
pnpm proof:company-research
pnpm proof:document-intelligence
pnpm proof:operational-request
pnpm proof:company-portability
pnpm proof:capability-packs
pnpm proof:security-hardening
pnpm benchmark:local-v1
pnpm release:verify:local-v1
```
