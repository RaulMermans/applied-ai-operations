# SDK installation paths

## Current source checkout

With Node `>=20.20.0 <21` and pnpm `10.26.0`:

```sh
git clone https://github.com/RaulMermans/applied-ai-operations.git
cd applied-ai-operations
pnpm install --frozen-lockfile
pnpm check
```

This is the Local V1 source distribution. It uses workspace packages.

## Local SDK release candidate

In a clean checkout of the Sprint 31 commit:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm sdk:pack
pnpm sdk:consumer
```

`sdk:pack` writes 17 tarballs and a commit-bound integrity manifest under `docs/release/out/sdk/`. `sdk:consumer` starts a disposable loopback registry, installs `@aao/framework@0.1.0-alpha.1` with **npm** in an external temporary project, installs TypeScript as a separate development dependency, compiles both examples, executes them, and invokes the installed CLI. `node scripts/sdk-consumer.mjs --pnpm` repeats the consumer proof with pnpm 10.26.0. The harness deletes the consumers and registries after each run. It uses the actual tarballs and does not inherit repository module resolution.

For manual local tarball installation, copy the 17 tarballs to a separate machine or directory and install the complete set:

```sh
npm install /absolute/path/to/sdk/*.tgz
```

The above manual command is a local tarball path, not a public npm command. The automated qualification uses a loopback registry to verify named dependency resolution across the closure. Use `pnpm release:verify:sdk` for the full Git-bound gate from a clean committed worktree.

## Future public npm installation

Public `npm install @aao/framework` is **not yet available**. Before publication, verify `@aao` scope ownership, publishing rights, final version, and release approval. No public publication is part of Sprint 31.
