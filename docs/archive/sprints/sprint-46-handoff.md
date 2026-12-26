# Sprint 46 handoff

Record: [sprint-46-completion.md](sprint-46-completion.md). Decision: [ADR-054](../../decisions/ADR-054-case-workspace-and-outbox-contract.md). Nothing here authorizes a publish, tag, or deployment.

## Upgrade an existing installation

Let every waiting Run finish. Then stop every control plane and worker, and start the new version. The two example Workflows have new versions, and a waiting Run continues only on the plan it started with. Old and new versions must not share a store. AAO does not check this yet: that is item 2 below.

There is no new database migration. An API client that looks for the Run status `WAITING` must now look for `WAITING_FOR_APPROVAL`.

## Decisions needed from the owner

1. **The exact version.** This list uses `1.0.0-rc.1`. The candidate is `0.1.0-alpha.9` today.
2. **The npm tag.** The publish script uses `alpha`. A release candidate needs another one, for example `next`. Keep `latest` for the final version.
3. **What ships.** `issue-triage` and its GitHub connector are not in the public npm set. The `outbox` starter now covers the first steps without them.
4. **API keys for the `viewer` role.** Open since Sprint 44.

## Sprint 47 (`v1.0-rc`) execution checklist

Do these in order. Each item is done when its check passes.

### 1. Long runs and failures

- [ ] Write one driver that starts Runs of both example Workflows for at least three tenants, with at least three workers on Postgres 16. Local doubles stand in for EspoCRM, GitHub, and the identity provider.
- [ ] During load, kill workers at random, restart Postgres, let the doubles time out or limit requests, and let leases expire.
- [ ] Include reviewers who edit, refuse, and decide twice at the same moment, and automatic continuation.
- [ ] Afterwards, compare the doubles with the store. **Done when** every approved change was written once or is parked for a person, no unapproved change was written, no tenant saw data of another, every Audit chain verifies, and no job stays without a state.
- [ ] Record duration, number of Runs, memory, and open connections at start and end. Keep a short version in CI, and run the long one by hand.

### 2. Refuse a store of another version

- [ ] Decide in an ADR what the version covers. The Postgres migrations have numbers and checksums, but records inside a store can also gain fields that an older version does not know, without a migration.
- [ ] Write the version into the store: a row in Postgres, a file in the local store. A store without it counts as older than the first version.
- [ ] Check it before the first read or write, in the control plane, the worker, the hosted server, and the CLI. A difference stops the process with a clear message. There is no switch to ignore it.
- [ ] Make a running old process stop too: it must check again when it claims a job, not only at the start.
- [ ] Say how to move a store forward, and test it. **Done when** tests show old with new and new with old, for both stores, and nothing was written in any of these cases.

### 3. Security pass and version change

- [ ] Run all negative evaluations, both correction gates, and the Postgres attack and crash suites on the release commit.
- [ ] Read what changed since Sprint 44 once more, above all sign-in, remote approval links, editable fields, and the text a reviewer sees.
- [ ] Get 0 advisories from `pnpm release:verify:security` and `pnpm release:verify:studio-security`, on the day of the release.
- [ ] Change the version in `scripts/sdk-package.mjs`, `scripts/public-npm-package.mjs`, `packages/framework/src/sdk-identity.ts`, `apps/control-plane/src/studio/pin.ts`, the four `aao.project.json` examples, and the documents that name it. `git grep 0.1.0-alpha.9 -- ':!docs/archive'` finds them.
- [ ] Rename the scripts, workflow, and npm tag that say `alpha`.
- [ ] Write the changelog, with the upgrade rule above.

### 4. Release

Every step needs the owner's approval on the day.

**Before the first publish**

- [ ] Add a `repository` field to the packed `package.json` files. They have none today, and npm compares it with the GitHub repository for trusted publishing. The spelling must match exactly.
- [ ] `scripts/public-npm-publish.mjs` calls `npm whoami` and `npm org ls` first. Trusted publishing gives a right to publish only, so expect both to fail there. Give the script a path that does not need them.
- [ ] Change the quickstart: replace the section that builds packages with `npm install` by name, and let `pnpm proof:quickstart` install the published names.

**First publish, by hand**

npm's documents name an existing package as a condition for setting up trusted publishing, so the first version of each of the 20 packages needs a token.

1. [ ] Merge to `main`, and wait for all CI checks.
2. [ ] Run the workflow **Public npm alpha qualification** with `publish=false`. Expect `AAO_PUBLIC_NPM_CONSUMER_READY`.
3. [ ] Store a short-lived npm token as the secret `NPM_ALPHA_TOKEN`. Run the workflow with `publish=true`.
4. [ ] Run `node scripts/public-npm-consumer.mjs --published`. It compares every published package with the checked archive.
5. [ ] Create the Git tag and the GitHub release. Neither exists today.

**Change to trusted publishing**

1. [ ] Prepare `rc.2` first. npm deletes a trusted publishing setup that has not published within 48 hours.
2. [ ] Give the publish job `id-token: write`, a GitHub-hosted runner, Node 22.14 or later, and a recent npm. npm's pages ask for 11.5.1 for publishing and 11.15.0 for the `npm trust` command.
3. [ ] Set up the publisher for all 20 packages: owner, repository, and the exact name of the workflow file. npm does not check these values when you save them.
4. [ ] Publish `rc.2` this way. Then delete the secret `NPM_ALPHA_TOKEN`, revoke the token, and forbid tokens in the package settings.

Read [npm's page](https://docs.npmjs.com/trusted-publishers/) and [the 48-hour rule](https://github.blog/changelog/2026-10-02-unvalidated-npm-trusted-publishing-configurations-now-expire/) again before you start. These rules change.

**Public demo on Cloud Run**

1. [ ] Build and test the image with the commands in the [demo guide](../../guides/cloud-run-demo.md).
2. [ ] Check whether the Cloud Build trigger deploys every push to `main` by itself. The guide says so, but nobody confirmed it from this repository. If it does, a merge is a deployment.
3. [ ] Deploy, then repeat the guide's `curl` checks on the public address. The request that tries to sign in must fail with 404 or 405.
4. [ ] Write down the previous revision before, so that you can return to it.

**Checks against real systems**

Only the EspoCRM pilot has ever passed, once, in Sprint 42 with the file store. Much has changed since. Use test systems with data you can lose.

- [ ] **EspoCRM:** the [live pilot](../../guides/live-pilot-account-qualification.md), with one approval, one edit, and one refusal.
- [ ] **GitHub:** `pnpm triage:live` on a test repository, as in the [example](../../../examples/issue-triage/README.md#run-it-live).
- [ ] **Identity provider:** the [hosted installation](../../guides/hosted-installation.md) with two tenants. Check the claims for tenant and role, that a person without a role is refused, and that sign-out ends the session.
- [ ] **A person:** somebody who has never seen AAO follows the quickstart alone. Write down the time and every place where they stopped.

If a check was not done, the release notes must say so.
