# Concepts

> Workflows control structure. Models propose. Tools perform capabilities. Policies control authority.

## Workflow and run

A **workflow** is a fixed graph of steps in YAML, JSON, or TypeScript. AAO checks and compiles it before anything runs. A **run** is one execution of it. A step is one of these:

| Kind | What it does |
| --- | --- |
| `deterministic` | Your own code |
| `model`, `agent` | A model drafts something, within limits you set |
| `tool` | Reads or changes a system |
| `approval` | Waits for a person |
| `final_output` | Ends the run |

A model cannot add a step or choose what it is allowed to do.

## Host

The **host** is your code around AAO. It says who the user is, which tools exist, and which roles people have. AAO trusts it, so it must identify people properly. The starter projects use demonstration identities.

## Tool and permission

A **tool** declares its inputs, its outputs, and a permission class. AAO checks the role of the requester before every call.

| Class | Runs when |
| --- | --- |
| `read_only`, `write_draft` | The role allows it |
| `external_side_effect` | The role allows it, the host has switched on this exact tool, and a person approved this exact content |
| `destructive`, `sensitive_data` | Never. AAO refuses them |

## Case Workspace

The files that belong to one run, such as a brief and the findings. The reviewer reads them next to the draft. They are limited in number and size, and another run cannot read them. You define the names with `defineCaseWorkspace`.

## Outbox

The change that is waiting, and later the change that was approved. Studio shows for each field what the system holds now, what was proposed, and what was approved. The workflow lists the fields a reviewer may edit:

```yaml
editPolicy:
  editable:
    - path: arguments.priority
      currentPath: arguments.previous.priority
      allowedValues: [low, normal, high, urgent]
    - path: arguments.reply
      type: text
      format: plain
      maxLength: 2000
```

A field is a choice, a list (`string_list`), or text. Everything not listed is locked. `describeOutbox` gives you the same view in code. [ADR-054](../decisions/ADR-054-case-workspace-and-outbox-contract.md) has the exact rules.

## Approval

An approval is tied to a fingerprint of the exact content. If the content changes, the approval no longer counts. The requester cannot approve their own request unless the workflow says so. An edit needs a reason, and only the edited version can run.

## Durability

With a store, runs and approvals survive a restart. The file store is for one process. [Postgres](../engineering/local-development.md#run-several-workers-on-postgres) is for several workers.

AAO records a write before it sends it. If the answer is lost, AAO asks the target system whether the write arrived. If that stays unclear, it stops and leaves the decision to a person.

## Trace, audit, evaluation

The **trace** shows what happened in a run. The **audit log** shows who decided what, in a chain that reveals later changes. **Evaluations** check behaviour before a release, and [corrections by reviewers](../../evals/corrections/README.md) can become such checks.
