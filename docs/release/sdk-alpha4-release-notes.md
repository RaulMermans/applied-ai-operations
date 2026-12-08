# AAO SDK 0.1.0-alpha.4

This prerelease distributes `@aao/framework` and its 16 required AAO packages for Node `>=22.23.4 <23.0.0`. It is an SDK alpha for local governed workflows, not a hosted service or production business-operations v1.

## Changes from alpha.3

- Migrates AAO schemas to patched Zod 4 and preserves the document integration's no-host-global-mutation boundary. The fixed document Tool definition is still validated by the canonical Tool Registry when a host registers it.
- Preserves the model request diagnostic for an empty message array and adapts Zod 4 issue paths and discriminated-union types without changing AAO's public contract versions.
- Keeps the CLI starter, project inspection, and the 17 packed artifacts on one exact prerelease version.

## Qualification and installation

`pnpm release:verify:sdk` checks the clean Git revision, Local V1 gates, package inventory and hashes, and independent npm and pnpm consumers. `pnpm release:verify:security` separately audits both installed runtime closures; both reports must pass for the same source commit before publication. Reports under `docs/release/out/` are local evidence and are not committed.

After public publication, install with `npm install @aao/framework@0.1.0-alpha.4`. Before publication, use the [qualified local tarballs](sdk-installation.md). The [framework quickstart](../framework/quickstart.md) shows a governed workflow, and `aao init my-project` generates a simulated read-only starter.

## Limits

Framework Approval waits cannot continue across a full process restart. The generated principal and account provider are demonstrations. External side effects, destructive operations, and sensitive-data Tool classes fail closed. There is no live model-provider qualification, authenticated remote Control Center, or hosted deployment. See [known limitations](local-v1-limitations.md).
