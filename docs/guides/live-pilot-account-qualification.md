# Live pilot: account qualification

One command runs the whole workflow against a real EspoCRM and a real local model, with a remote approval and an automatic resume. It uses synthetic data and binds loopback only.

## Before you start

- Node `>=22.23.4 <23`, pnpm `10.26.0`, and `pnpm install` done.
- Docker with Compose, running. The first run downloads about 1.5 GB.
- Ollama, running, with one model already pulled. For example:

```sh
ollama pull qwen2.5:3b
```

## Run it

```sh
AAO_OLLAMA_MODEL=qwen2.5:3b pnpm pilot:live
```

The command builds the repository, starts a disposable EspoCRM, creates an API user that can only read and edit Accounts, adds two synthetic Accounts, starts Studio, and prints `PASS` or `FAIL` for each check. At the end it removes EspoCRM and its data.

It ends with `AAO_LIVE_PILOT_PASSED` and exit code 0, or `AAO_LIVE_PILOT_FAILED` and exit code 1. The evidence is a JSON file in `docs/release/out/live-pilot/`. It has no key, token, or link.

## Decide yourself

By default the script opens the signed link's endpoint itself, so nobody has reviewed anything. To make the decision in a browser:

```sh
AAO_OLLAMA_MODEL=qwen2.5:3b pnpm pilot:live --human
```

It prints the link and waits up to an hour. Approve the change: the remaining checks expect an approved change, so a rejection ends the pilot as failed. It also prints two Studio sign-in tokens so that you can watch the Run.

To receive the request in Slack, create an incoming webhook for a channel that only the reviewer can read. Then set these before the command with `--human`:

| Variable | Value |
| --- | --- |
| `AAO_REMOTE_APPROVAL_FORMAT` | `slack` |
| `AAO_REMOTE_APPROVAL_WEBHOOK_URL` | The incoming webhook address |
| `AAO_REMOTE_APPROVAL_SECRET` | 32 random bytes or more, for example from `openssl rand -hex 32` |
| `AAO_REMOTE_APPROVAL_PUBLIC_URL` | Where the reviewer's browser reaches the approval page |
| `AAO_REMOTE_APPROVAL_PORT` | Local port of that page, 4100 by default |

If the reviewer uses the same machine, the public address is `http://127.0.0.1:4100`. For a phone, put an HTTPS tunnel in front of port 4100 only. Never expose the Studio port.

## Other options

| Setting | Effect |
| --- | --- |
| `--keep` | Leaves EspoCRM and the project in place, and prints how to remove them |
| `AAO_ESPOCRM_PORT` | Uses another port than 8080 |
| `AAO_OLLAMA_BASE_URL` | Uses another address than `http://127.0.0.1:11434` |

## What it checks

1. The model is present and its digest is recorded.
2. A live model proposal passes AAO's schema and evidence checks. The model may abstain, or its answer may be refused. The script then tries again, up to three times.
3. The reviewer webhook gets one signed request. A forged link is refused, and nothing is written before the approval.
4. The approval resumes the Run. EspoCRM holds the approved value and its version went up by exactly one.
5. The approver, the channel, and the automatic resumer are recorded separately.
6. A used link is refused, and a repeated resume writes nothing.
7. A colleague edits the second Account while its approval is open. AAO does not overwrite the edit. (Not with `--human`.)

## If it fails

| Message | What to do |
| --- | --- |
| `Set AAO_OLLAMA_MODEL…` or `Ollama is reachable` fails | Start Ollama and check the name with `ollama list` |
| `An earlier pilot is still there` | `docker compose -p aao-live-pilot down -v` |
| `The model proposed no change` | Use a larger model. AAO worked: it refused or recorded what the model said |
| Port 8080 is in use | Set `AAO_ESPOCRM_PORT` |

## What a pass does not show

It is one workflow with synthetic data on one machine. It says nothing about model quality in general, production load, or a real customer's CRM. HTTP 429, 503, and lost responses are tested with local doubles in `examples/account-qualification/test/remote-approvals.test.ts`, because a healthy EspoCRM does not produce them on demand.
