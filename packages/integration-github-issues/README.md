# `@aao/integration-github-issues`

Optional Integration Fabric package: GitHub issue triage as normal AAO Tools. It is **not** part of the `@aao/framework` SDK closure. It uses Node's own `fetch` and adds no dependency.

| Tool | Effect |
| --- | --- |
| `github.issue.get` | Reads one issue and the names of the repository's labels |
| `github.issue.similar` | Searches the same repository for issues with similar titles. Best effort |
| `github.issue.apply_triage` | Sets a priority label, adds labels, and posts one comment. Needs an approved proposal |

The host supplies the token and the list of allowed repositories. The model never receives an endpoint, a token, or a generic HTTP Tool.

## What happens when something goes wrong

GitHub has no idempotency key and no version check for issue comments. The order of the write makes up for part of that: labels first, because repeating them changes nothing, and the comment last. The comment ends with an invisible marker, a hash of the Tool execution and the approved payload.

| GitHub's answer | Result |
| --- | --- |
| `429`, or `403` with a rate limit | Not applied. May be retried, after the time GitHub asks for |
| `502`, `503`, `504`, a timeout, or a lost connection before the comment | Not applied. May be retried |
| The same while the comment was sent | Unknown. Only the marker can settle it |
| The marker is there, with the approved text | Applied. Nothing is sent again |
| The marker is not there | A person decides. The first request may still arrive |
| The marker is there with another text, or there are too many comments to read | A person decides |
| `401`, other `403`, `404`, `410`, `422` | Final refusal |

A write is refused before anything is sent if the repository is not allowed, the issue is closed, is a pull request, or has a new title or text since it was read, or if a label does not exist. AAO does not create labels.

These are claims about this adapter, tested against a local HTTP double. See `GITHUB_ISSUES_PROVIDER_CAPABILITIES`.
