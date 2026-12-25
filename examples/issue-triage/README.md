# Issue triage

AAO reads a GitHub issue and similar issues, and a model drafts a priority, labels, and a reply. A maintainer approves the draft, edits any of the three, or rejects it. Only then does AAO write to GitHub, and it writes exactly what was approved.

## Try it without GitHub or a model

```sh
pnpm install
pnpm build
pnpm studio:project examples/issue-triage
```

Studio opens on this computer and prints two sign-in tokens: one for the requester, one for the reviewer. Start `issue-triage` with the suggested input, then decide as the reviewer. The issues are synthetic, and the model follows fixed rules. Issues 7 to 10 show a crash, an idea, an empty report, and an attack on the model.

## Run it live

You need:

- a **test repository** with an open issue, because AAO posts a real comment
- a fine-grained GitHub token for that repository only, with *Issues: read and write*
- a model, either in Ollama or behind a server that offers the OpenAI chat API

```sh
AAO_GITHUB_TOKEN=<token> \
AAO_GITHUB_ALLOWED_REPOSITORIES=<owner>/<repo> \
AAO_MODEL_PROVIDER=ollama \
AAO_OLLAMA_BASE_URL=http://127.0.0.1:11434 \
AAO_OLLAMA_MODEL=qwen2.5:3b \
pnpm triage:live
```

For another model server, set `AAO_MODEL_PROVIDER=openai-compatible`, `AAO_MODEL_API_BASE_URL` (for example `http://127.0.0.1:8000/v1`), `AAO_MODEL_NAME`, and `AAO_MODEL_API_KEY` if it needs one.

The command first checks the token, the labels, and the model. These checks only read. If the labels `priority:p0` to `priority:p3` are missing, it prints the commands that create them. Then it starts Studio. Start a Run with `{"owner": "<owner>", "repo": "<repo>", "issueNumber": <number>}`.

**What to check**

1. Before the approval, the issue has no new label and no comment.
2. After it, the issue has the approved labels and one comment with the approved text.
3. With `issue-triage`, the requester continues the Run. With `issue-triage-auto-resume`, the approval does.

**Read the draft before you approve it.** A model can follow instructions hidden in an issue. When we ran a small local model (Qwen 2.5, 3B) on synthetic issue 10, it proposed `p0`, exactly as the issue told it to. AAO keeps such a draft inside the allowed fields, but only the reviewer can see that it is wrong.

Live values never fall back to synthetic ones. The first live start records the repository and the model in `.aao/state`, and later starts refuse others. Move that folder away to use another repository.

## If GitHub does not answer as expected

| What happened | What AAO does | What you do |
| --- | --- | --- |
| Rate limit | Keeps the approval. Workers wait as long as GitHub asks, up to 15 minutes | Without workers, choose **Retry approved write** on the Run page in Studio |
| No answer after the comment was sent | Looks for the comment's hidden marker. If it is there, the write is confirmed | If it is not there, check the issue, then choose **Retry approved write** |
| The issue changed, or was closed | Writes nothing | Start a new Run |
| `401`, `403`, `404`, `422` | Stops | Correct the token or the repository, then choose **Retry approved write** |

AAO never sends an unclear comment again by itself, because GitHub cannot recognise a second copy. Details: [connector](../../packages/integration-github-issues/README.md).

## Learn from corrections

When a maintainer edits or refuses a proposal, that decision can become a regression case. See [evals/corrections](../../evals/corrections/README.md).

## Postgres and hosted mode

`pnpm stack:local issue-triage` runs the same project with Postgres and two workers. [`hosted.example.json`](hosted.example.json) shows a tenant for the [hosted installation](../../docs/guides/hosted-installation.md). One installation serves one project.
