# Checklist before 1.0.0

These checks need accounts, real systems, or another person, so no automatic test can do them. **All of them are open.** `1.0.0` waits until every one has passed on the same release candidate, or until its owner writes down why it is left out.

Use test systems, and data that you can lose. Write down for each check: the date, the version, who did it, the result, and what went wrong. A failed check needs a fix, a regression test, and a new release candidate.

| # | Check | Result | Date | By |
| --- | --- | --- | --- | --- |
| 1 | First publication on npm | Open | | |
| 2 | Real identity provider | Open | | |
| 3 | Real GitHub repository | Open | | |
| 4 | Real EspoCRM and model | Open | | |
| 5 | Public demo | Open | | |
| 6 | A developer outside the project | Open | | |
| 7 | Publication without a token | Open | | |

## 1. First publication on npm

Follow [Public npm, step 1](public-npm.md#step-1-the-first-version-with-a-token).

- [ ] The workflow without publication ends with `AAO_PUBLIC_NPM_CONSUMER_READY`.
- [ ] All 20 packages are published with the tag `rc`, and the check of the registry ends with `AAO_PUBLIC_NPM_REGISTRY_READY`.
- [ ] Look at `distTags` in the publication report. If `latest` also points to rc.1, write that into the release notes.
- [ ] Create the Git tag and the GitHub release.
- [ ] Only now, change the [quickstart](../framework/quickstart.md) and the README from "build from source" to `npm install` by name, and let `pnpm proof:quickstart` use the published names.

## 2. Real identity provider

Follow the [hosted installation](../guides/hosted-installation.md) with a real provider, two tenants, two workers, and Postgres 16.

- [ ] A requester, a reviewer, and an admin sign in, and each sees the right role and tenant.
- [ ] A person without a tenant or a role gets 403.
- [ ] A requester starts a Run, the reviewer opens the link from the message, signs in, and approves. The Run finishes without another click.
- [ ] The same link opened by another reviewer changes nothing.
- [ ] A person of the second tenant does not see the Run, in any list or by its address.
- [ ] Sign-out ends the session. An admin disables a person, and their next click is refused.
- [ ] Restart the control plane during a Run. The session and the Run continue.

## 3. Real GitHub repository

Follow [Run it live](../../examples/issue-triage/README.md#run-it-live) with a repository that you can delete.

- [ ] An approved proposal, one that you corrected, and one that you rejected.
- [ ] GitHub shows exactly the approved labels and one comment for each approved change, and nothing for the rejected one.
- [ ] Take away the token's right to write, and approve once more. The Run stops with a clear reason.

## 4. Real EspoCRM and model

Needs Docker and Ollama. Follow the [live pilot](../guides/live-pilot-account-qualification.md).

- [ ] The pilot ends with `AAO_LIVE_PILOT_PASSED`.
- [ ] The same with `--human`, so that a person has read and approved the change.
- [ ] Run it with `--keep`, start Studio on the project that it leaves, and correct one proposal and reject another. EspoCRM holds only what was approved.

## 5. Public demo

Whether a merge to `main` deploys the demo by itself is not confirmed. Look at the Cloud Build trigger **before** the merge.

- [ ] Write down the revision that runs now, so that you can return to it.
- [ ] The image is built and passes the [commands in the guide](../guides/cloud-run-demo.md#verify-the-image).
- [ ] The public address shows Studio, a Run that is `WAITING_FOR_APPROVAL`, and the files of a sample case.
- [ ] A `POST` to `/api/v1/studio/session` gets 404 or 405, and there is no sign-in and no approval button that works.
- [ ] The service has no secret and no database connection, and its account has no role in the project.

## 6. A developer outside the project

Somebody who has not worked on AAO, on their own computer, with the public documents only. Do not help. Do this after check 1, so that they install from npm.

- [ ] They run `aao init support-desk --template outbox`, start a Run, correct the proposal, and approve it.
- [ ] They change one thing of their own: a field, a permission, or the tool.
- [ ] Write down the time of each step, every place where they stopped, and their own words. More than 30 minutes until the first approved Run, or one place where they could not go on alone, is a failed check.

## 7. Publication without a token

Do this when `rc.2` or `1.0.0` is ready to publish, not earlier: npm deletes a setup that is not used within 48 hours. Follow [Public npm, step 2](public-npm.md#step-2-every-later-version-without-a-token).

- [ ] All 20 packages are published by the workflow without any secret.
- [ ] The secret `NPM_PUBLISH_TOKEN` is deleted, the token is revoked, and the packages accept no token any more.
