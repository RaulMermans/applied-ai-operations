# Independent Studio installation

Studio is optional. `@aao/framework` remains the lightweight SDK. Compiled frontend assets live in `@aao/studio`. The existing Fastify control plane in `@aao/control-plane` serves them. There is no second backend and no extra bundler at install time.

The source workspace path below uses locally packed tarballs. The separate public npm candidate and its installation commands are in [public npm distribution](public-npm.md).

## Prerequisites

- Node `>=22.23.4 <23`
- A packed SDK set from `pnpm sdk:pack` (`0.1.0-alpha.9`)
- A packed Studio set from `pnpm studio:pack`

## Fresh directory (verified path)

From a directory **outside** this repository, with no `pnpm-workspace.yaml` and no `NODE_PATH` pointing at the checkout:

```sh
mkdir /tmp/aao-studio-app && cd /tmp/aao-studio-app
npm init -y
npm install /absolute/path/to/docs/release/out/sdk/*.tgz \
  /absolute/path/to/docs/release/out/studio/*.tgz
```

SDK-only (`@aao/framework` without the Studio tarballs) must print `AAO_STUDIO_UNAVAILABLE` and exit 2.

```sh
npx aao studio --demo
# ERROR AAO_STUDIO_UNAVAILABLE: ...
```

With `@aao/control-plane` and `@aao/studio` installed:

```sh
npx aao studio --demo --port 4000
# Open http://127.0.0.1:4000/studio
# Paste AAO_STUDIO_OPERATOR_TOKEN from stdout
```

Trusted project (fixture CRM, not live EspoCRM):

```sh
# copy or init a project that has a trusted host
AAO_EXECUTION_MODE=fixture npx aao studio --project ./account-qualification
```

Operational journey from that install (fixture CRM, labelled `demo.analyst` / `demo.manager`):

```sh
# copy examples/account-qualification into the consumer directory, then:
AAO_EXECUTION_MODE=fixture npx aao studio --project ./account-qualification --port 4000
```

Paste the requester token, inspect the workflow, start a Run, sign in as the reviewer to resolve the exact Approval, sign back in as the requester to resume, inspect the confirmed outcome, then Ctrl+C.

`pnpm proof:studio-install` automates that path against packed tarballs. It is **not** independent human adoption.

Shut down with Ctrl+C. Tokens are process-scoped and must not be placed in URLs or committed files.

## Source checkout fallback

```sh
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification
```

## Boundaries

- React stays in the Studio build. It is not a `@aao/framework` dependency.
- Layout and inspection graphs are not execution sources and do not change plan fingerprints.
- Fixture demonstrations are not live-provider qualification.
