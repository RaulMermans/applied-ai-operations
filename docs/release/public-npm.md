# Public npm alpha distribution

The public npm organization is `@applied-ai-operations`, owned by `raulmermans`. The source workspace keeps its private `@aao/*@0.0.0` identities. The committed release staging step rewrites the qualified 18-package SDK closure and the two optional Studio archives into 20 public `@applied-ai-operations/*@0.1.0-alpha.9` tarballs. It rewrites internal imports, declarations, package dependencies, and package READMEs; it does not change canonical runtime contracts.

The output is under ignored `docs/release/out/public-npm/`. Its manifest binds each source tarball hash, final tarball hash, scope, version, and source commit. The builder checks source hashes, archive layout and content, the exact rename, and the absence of local dependency references. It does not publish.

From a clean committed source, run in order:

```sh
pnpm release:verify:sdk
pnpm release:verify:security
pnpm studio:pack
pnpm proof:studio-install
pnpm release:verify:studio-security
node scripts/public-npm-package.mjs
node scripts/public-npm-consumer.mjs
```

The final consumer gate installs the public names without npm credentials from a disposable loopback registry in both npm and pnpm projects outside the monorepo. It checks the complete 20-package lock closure, TypeScript, Framework public API, governed examples, CLI, served Studio assets, and fresh npm and pnpm production-runtime audits. Its verdict must be `AAO_PUBLIC_NPM_CONSUMER_READY` on the same clean source commit before publication.

After all gates pass, the authenticated owner publishes with `node scripts/public-npm-publish.mjs`. The command rechecks the clean source, current gate reports, organization ownership, and every tarball hash. It publishes in dependency order with `--access=public --tag=alpha`, verifies each registry integrity, and writes a resumable progress record under ignored `docs/release/out/public-npm-publish.json`. An existing version is reused only when its registry integrity matches the candidate. A failed step stops publication and cannot be reported as a complete release.

The public prerelease uses npm's `alpha` dist-tag. `latest` remains untouched. After publication, install on Node `>=22.23.4 <23` with:

```sh
npm install @applied-ai-operations/framework@0.1.0-alpha.9
# Optional local Studio:
npm install @applied-ai-operations/control-plane@0.1.0-alpha.9 @applied-ai-operations/studio@0.1.0-alpha.9
```

Studio's automated journey uses fixture CRM and a scripted model. It is not live EspoCRM/model qualification or independent human adoption. The source workspace remains private and local-first; only the inspected staged tarballs are candidates for public npm.

Use the **Public npm alpha qualification** workflow on `main` for publication. Dispatch with `publish=false` first, then with `publish=true` after the release gates pass. If npm returns `EOTP`, the owner must supply a publishing credential allowed by the organization's 2FA policy for this scope through the GitHub Actions secret `NPM_ALPHA_TOKEN`. Never enter an OTP or token into the repository or a workflow input.

After publication, `node scripts/public-npm-consumer.mjs --published` installs from the public registry with an empty npm cache and compares the lockfile origin and integrity of every AAO package with its qualified artifact. It exercises TypeScript, the SDK, CLI, Studio, and a cross-process approval and resume. The result is recorded separately in `public-npm-registry.json`.
