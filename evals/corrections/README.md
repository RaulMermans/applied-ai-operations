# Human corrections

Each file is one proposal that a reviewer edited or refused, exported and redacted by `aao-corrections export` ([ADR-053](../../docs/decisions/ADR-053-human-corrections-as-regression-cases.md)). The four cases here come from fixture Runs of `issue-triage` and `account-qualification`. Their data is synthetic, and their Audit references point to local test Runs that no longer exist.

## Add a case

1. Export the corrections of one Workflow. With a database, also name the tenant with `--tenant`.

   ```bash
   pnpm corrections:export --project examples/issue-triage --workflow issue-triage
   ```

2. Read each new file in `examples/issue-triage/.aao/corrections`. Look for names, customer data, and secrets that the redaction does not know. Delete the file if you find any.
3. Add the case. Use `--require` for a phrase that every good text must hold.

   ```bash
   pnpm corrections:add examples/issue-triage/.aao/corrections/<case>.json
   ```

4. Read the change under `evals/`, run the gate, and commit.

   ```bash
   pnpm eval:corrections
   ```

## Check a new prompt or model

The gate uses no model. To test a real one, start a Run in Studio with the `input` of the case, wait for its proposal, and judge it:

```bash
pnpm corrections:check --project examples/issue-triage --case evals/corrections/<case>.json --run <run id>
```

The command ends with 0 if the proposal follows the correction, and with 1 if it does not.
