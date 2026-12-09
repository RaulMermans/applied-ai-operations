# SDK installation paths

## Current source checkout

For the Sprint 32 candidate, use Node `>=22.23.4 <23` and pnpm `10.26.0`:

```sh
git clone https://github.com/RaulMermans/applied-ai-operations.git
cd applied-ai-operations
pnpm install --frozen-lockfile
pnpm check
```

This is the Local V1 source distribution. It uses workspace packages.

## Local SDK release candidate

In a clean checkout of a committed Sprint 32 candidate:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm sdk:pack
pnpm sdk:consumer
```

`sdk:pack` writes 18 tarballs and a commit-bound integrity manifest under `docs/release/out/sdk/`. The current local candidate is `0.1.0-alpha.9`; `0.1.0-alpha.8` and earlier remain historical. Optional Studio tarballs are separate (`pnpm studio:pack`, [Studio installation](studio-installation.md)). `sdk:consumer` starts a disposable loopback registry, installs `@aao/framework` with **npm** in an external temporary project, compiles the existing examples, invokes the installed CLI, and then scaffolds, installs, compiles, inspects, and executes a generated project. `node scripts/sdk-consumer.mjs --pnpm` repeats the proof with pnpm 10.26.0. The harness deletes consumers and registries after each run. It uses actual tarballs without repository module resolution.

For manual local tarball installation, copy the 18 tarballs to a separate machine or directory and install the complete set:

```sh
npm install /absolute/path/to/sdk/*.tgz
```

The above manual command is a local tarball path, not a public npm command. The automated qualification uses a loopback registry to verify named dependency resolution across the closure. Use `pnpm release:verify:sdk` for the full Git-bound gate from a clean committed worktree.

## Public npm candidate

The public package identity is `@applied-ai-operations/framework@0.1.0-alpha.9`; the private source workspace retains `@aao/framework@0.0.0`. See the [public npm distribution procedure](public-npm.md) for the staging, qualification, and installation contract. The historical Sprint 32 `@aao` candidate was never published.
