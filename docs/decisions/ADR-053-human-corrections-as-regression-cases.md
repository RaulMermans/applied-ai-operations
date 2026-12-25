# ADR-053: Human corrections as regression cases

Status: accepted (Sprint 45)

## Context

A reviewer who edits or refuses a proposal says exactly what was wrong with it. Since Sprint 41, `exportCorrection` could turn that decision into data, but nothing used it. The next prompt or model could repeat the same mistake, and no test would notice.

The data is also sensitive. It holds the text of a CRM record or an issue, and people paste credentials into both.

## Decision

**A command exports, a person decides.** `aao-corrections export` writes one JSON file per edited or refused proposal of one Workflow. The files go to a folder that Git ignores. A person reads each file and adds it with `pnpm corrections:add`, which changes `evals/` in the working tree. The change is reviewed like any other commit. Nothing becomes a test without a person.

**Only proven decisions.** The decision must match the digest in the hash-chained Audit. The case names that entry: stream, sequence, event hash, and decision digest. A damaged chain ends the command with an error code.

**One tenant, and only if it agreed.** With a database, `--tenant` is required. In hosted mode the operator must also set `"correctionsExport": true` for that tenant. The default is off. Row-level security limits the reads as everywhere else.

**Studio has no download button.** A download would skip the step where a person reads the case, and it would let anyone with a Studio role take out what only an operator should. Studio still starts no evaluation.

**Redaction, then refusal.** The export replaces values under credential-like keys, known token formats, authorization and cookie headers, URL credentials, private keys, email addresses, the credentials of its own process, and the names of the people in the Run. If that would change a value the test must compare, the case is refused. A weaker test is never written in its place.

Redaction knows forms, not meaning. It does not find a customer's name or a secret in an unknown format. The person who reads the case is the real control.

**What the grader compares.** `aao.correction-regression@1.0.0` reads the proposal of a Run:

| Field | Rule |
| --- | --- |
| Choice | Equals the approved value |
| List of entries | Holds the same entries in any order |
| Text | Is not the refused draft. Case and spacing do not count. It must also hold any phrase that a person required with `--require` |
| Refused proposal | At least one decided field differs, or the Run completed without a proposal |

Two good comments are rarely equal, so text is never compared with the reviewer's own words. This means that a new bad text can pass. A required phrase narrows that.

**Existing formats.** A case becomes one Eval definition, two dataset cases with pinned fixtures (the refused draft must fail, the approved payload must pass), a baseline, and a gate policy, as in [ADR-023](ADR-023-eval-analytics-ci-gates-and-adapter-verification.md). A refusal has only the first of the two cases, because it has no right answer. `aao eval ci --suite corrections` is part of `pnpm check`.

**Two different questions.** The gate asks whether the grader and the committed cases still tell bad from good. It needs no model and no network, so it says nothing about a prompt that changed today. For that, start a new Run with the input of the case, then run `aao-corrections check --case <file> --run <id>`. It judges the real proposal of that Run. It is not part of CI, because a live model is neither free nor repeatable.

## Consequences

- The committed cases come from fixture Runs of both example Workflows. Their data is synthetic.
- The scripted models of the examples still give the refused answers. A test proves that the committed cases catch them.
- A case holds the input and the files that the reviewer saw. Keep a private repository for cases of real customers.
- Adding a case raises the version of the dataset, the baseline, and the policy. Removing one needs an edit by hand of all of them, and the gate fails until that is complete.
- An installation serves one project, so it exports that project's Workflows only.
