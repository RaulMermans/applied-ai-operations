# Publish on npm

**Nothing has been published yet.** Every publication needs the owner's decision on that day.

20 packages are public, under the organization `@applied-ai-operations`: the 18 packages of the SDK, `studio`, and `control-plane`. The source keeps its private names, `@aao/*` at `0.0.0`. The build changes the names and sets the version, in the packed files only.

| | Version | How | Why |
| --- | --- | --- | --- |
| Step 1 | `1.0.0-rc.1` | With a token | npm sets up trusted publishing only for a package that exists |
| Step 2 | `rc.2`, `1.0.0`, and later | Without a token | npm trusts this repository's workflow. No secret can leak |

The npm tag follows from the version: `rc` for a release candidate, `latest` for a final version. Nobody types it.

## Check the packages

From a commit without local changes, in this order:

```sh
pnpm release:verify:sdk
pnpm release:verify:security
pnpm studio:pack
pnpm proof:studio-install
pnpm release:verify:studio-security
node scripts/public-npm-package.mjs
node scripts/public-npm-consumer.mjs
```

The last command installs the 20 packages by their public names from a registry on this computer, with npm and with pnpm, outside the repository. It compiles and runs the examples, opens Studio, and asks npm for known advisories. It must end with `AAO_PUBLIC_NPM_CONSUMER_READY`. The publish command refuses results of another commit, and results that are older than a day.

## Step 1: the first version, with a token

1. Merge to `main`, and wait for all checks.
2. Start the workflow **Public npm release** on `main` with `publish: no`. It must pass.
3. Create a granular npm token with a short life that may publish in the organization, and that works without a one-time code if the organization asks for one. Store it as the GitHub Actions secret `NPM_PUBLISH_TOKEN`. Never put a token or a code into the repository or into a field of the workflow.
4. Start the workflow again with `publish: token`.
5. Look at the two reports it stores. `public-npm-publish.json` must say `PUBLIC_NPM_PUBLISHED` and lists the tags of each package. `public-npm-registry.json` must say `AAO_PUBLIC_NPM_REGISTRY_READY`.

If it stops in the middle, start it again. A package that is already there is accepted only if it is identical.

As far as we know, npm sets `latest` for the first version of a new package even when another tag was asked for. We could not confirm it in advance. If it happens, leave it and write it into the release notes: `1.0.0` replaces it.

The same without GitHub, signed in to npm as the owner: `node scripts/public-npm-publish.mjs`.

## Step 2: every later version, without a token

Do all of this on the day of the publication. npm deletes a setup that has not published [within 48 hours](https://github.blog/changelog/2026-10-02-unvalidated-npm-trusted-publishing-configurations-now-expire/).

1. Read [npm's page](https://docs.npmjs.com/trusted-publishers/) again. These rules change.
2. For **each of the 20 packages**, set up GitHub Actions as the trusted publisher: owner `RaulMermans`, repository `applied-ai-operations`, workflow `public-npm-release.yml`, no environment. npm does not check these values when you save them, so compare the spelling.
3. Start the workflow on `main` with `publish: trusted`.
4. When it has passed, delete the secret `NPM_PUBLISH_TOKEN`, revoke the token, and forbid tokens in the settings of every package.

This path was never used. Only its refusal for packages that do not exist was tried.

## What a user installs

Node `>=22.23.4 <23`:

```sh
npm install @applied-ai-operations/framework@1.0.0-rc.1
# Optional, for Studio:
npm install @applied-ai-operations/control-plane@1.0.0-rc.1 @applied-ai-operations/studio@1.0.0-rc.1
```
