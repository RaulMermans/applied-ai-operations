# Sprint 42 handoff

Record: [sprint-42-completion.md](sprint-42-completion.md). Nothing here authorizes a publish, tag, or deployment.

## Finish the Phase 1 gate

1. On your machine, run `AAO_OLLAMA_MODEL=<model> pnpm pilot:live`, then again with `--human`. See the [live pilot](../../guides/live-pilot-account-qualification.md).
2. Send one request to a real Slack channel and approve it from a phone. Put the tunnel in front of the approval port only, never Studio.
3. Ask someone who did not build this to review one case. Note whether they open the findings, what they would edit, and how long they take.

## Changes that affect other code

- **Durability root.** Older AAO versions refuse records written by this one. Do not mix versions on one root.
- **Workflow** `account-qualification-auto-resume@1.0.0` is new. `account-qualification` keeps its version.
- **Public types** are additive. `ToolHandler.reconcile` is optional; without it, an unknown result stays blocked.
- **Compose** pins EspoCRM 10.1.10 by digest. Update the digest on purpose.

## Sprint 43: durable multi-worker runtime

Nothing below is implemented. No Postgres, queue, or OIDC was added.

| Where | What to do |
| --- | --- |
| `packages/durability/src/store.ts`, `DurabilityStore` | Implement it on Postgres first. Every compare-and-set in the file store is a conditional update |
| `packages/durability/src/file-store.ts`, `.writer.lock` | Replaced by a lease per Run with a fencing token. The write-ahead external action must check the token before it calls the provider |
| `apps/control-plane/src/studio/operations.ts`, `continueAfterApproval` | Today it runs in the request that approved. Make it a claimed job, so a crash between approval and resume heals itself |
| The same file, `withWriter` | An in-process queue. Remove it once the lease exists, not before |
| `packages/framework/src/app.ts`, `admitExternalRetry` | Keep it as the only way to retry. A worker must never retry an unknown result without it |
| `apps/control-plane/src/remote/ledger.ts`, `consumeToken` | Exclusive file creation becomes a unique insert, before the decision |
| `packages/observability/src/recorder.ts`, `audit/recorder.ts` | The bounded append retry suits two hosts. Many workers need the database to assign the sequence |
| `apps/control-plane/src/remote/service.ts`, `decide` | OIDC goes here: require a signed-in subject that maps to `claims.reviewerId`. The token then selects the case and no longer proves the person |
| `apps/control-plane/src/studio/session.ts` | OIDC for Studio. Resolve the principal on the server, never from the request |
| `aao.project.json`, `reviewEntry` | One reviewer today. Several reviewers need several links and one decision, which the approval engine already guarantees |

## Release checklist

`0.1.0-alpha.9` was never published, and the archives have changed in three sprints. Use a new version.

### 1. Version

- [ ] Change `SDK_VERSION` in `scripts/sdk-package.mjs`, `packages/framework/src/sdk-identity.ts`, and `apps/control-plane/src/studio/pin.ts`.
- [ ] Change the pins in the three `examples/*/aao.project.json` files, `scripts/public-npm-package.mjs`, and the two Framework tests that name the version.
- [ ] Change the current guides: `README.md`, `apps/studio/README.md`, `docs/release/{versioning,sdk-installation,sdk-distribution,studio-installation,public-npm}.md`, `docs/architecture/studio.md`, `docs/capabilities.md`, `docs/guides/integrate-real-provider.md`. Leave older sprint records alone.
- [ ] Find the rest with `git grep -n "0.1.0-alpha.9"`.
- [ ] Run every gate in the completion record again on the version commit.

### 2. First publish

npm sets up a trusted publisher on a package that already exists. `@applied-ai-operations/*` has none yet, so OIDC cannot do the first publish. This corrects the Sprint 40 advice.

- [ ] Create a granular token limited to the `@applied-ai-operations` scope, with write access, a short expiry, and "bypass 2FA". Store it as `NPM_ALPHA_TOKEN`. The last attempt failed with `EOTP` because the token lacked that setting.
- [ ] Run the workflow from `main` with `publish: true`.
- [ ] Check that every package is there and that the published-consumer step passed.

### 3. Trusted publishing, from the second release

- [ ] On npmjs.com, add a trusted publisher to each package: this repository, workflow `public-npm-alpha.yml`. npm expects the first publish through it within two days.
- [ ] Apply the patch below, publish the next alpha, then delete `NPM_ALPHA_TOKEN` and forbid token publishing on each package.

The patch is not applied, because nothing here can test it: it needs existing packages and a real publish. The token stays out of the qualification job on purpose, since that job runs on pull requests.

```yaml
  publish:
    needs: qualify
    if: github.event_name == 'workflow_dispatch' && inputs.publish && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: pnpm/action-setup@v4
        with:
          version: 10.26.0
      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc
      - run: npm install --global npm@^11.5.1
      - uses: actions/download-artifact@v4
        with:
          name: public-npm-alpha-candidate
          path: docs/release/out
      - run: node scripts/public-npm-publish.mjs
      - run: node scripts/public-npm-consumer.mjs --published
```

Also:

- Remove the "Publish", "Verify published", and "Preserve publication result" steps from `qualify`, and move the last one to this job.
- In `scripts/public-npm-publish.mjs`, skip the `npm whoami` and `npm org ls` checks when there is no token. OIDC signs in only for `npm publish`, so they would fail.
- `npm publish` adds provenance and checks it against the package's `repository` field. The public packages have no such field today. Add it in `scripts/public-npm-package.mjs` first, with this repository's exact URL.

### 4. Hosted demo

- [ ] Redeploy Cloud Run from `main`. The running image is older than Sprint 40.
- [ ] Set no `AAO_REMOTE_APPROVAL_*` variable. The demo ignores them, and a test covers that, but they do not belong there.
- [ ] Check the live service:

```sh
curl -s -o /dev/null -w '%{http_code}\n' "$DEMO/studio"                                  # 200
curl -s -o /dev/null -w '%{http_code}\n' "$DEMO/approve"                                 # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$DEMO/api/v1/remote/decision"          # 405
```

## Known gaps worth a decision

- `findings.json` is readable now, but nobody has shown that reviewers use it.
- Artifacts have no retention or deletion. Agree on this before real customer data.
- Evaluation export of corrections is still not connected.
