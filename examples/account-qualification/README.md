# Account qualification

Governed EspoCRM Account qualification: retrieve evidence, bound model assessment, human Approval, exact mutation, read-back.

Default execution uses a **synthetic fixture CRM** and a **scripted model** (`AAO_EXECUTION_MODE=fixture`). That is not live EspoCRM. Setting any live provider variable without `AAO_EXECUTION_MODE=live` (complete CRM URL, API key, explicit allowlist of real record ids, Ollama base URL and model) fails closed — it does not fall back to fixtures. Provider identity is recorded under the durability root so a later target change cannot silently retarget an approved operation.

```sh
npm run build
aao run account-qualification --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
```

Reviewer identity `demo.manager` is a labelled test principal, not an independent human.

## Case workspace and outbox (prototype)

Each Run keeps `brief.md`, `findings.json` and `proposed-crm-update.json` in its own checkpointed state. They are evidence for the reviewer and carry no authority. In Studio, the reviewer can approve the proposal, correct `arguments.newType` to another allowed type and approve that, or reject it. Every other field is locked, and an abstention cannot be turned into a CRM write. See [ADR-048](../../docs/decisions/ADR-048-edited-approvals.md).

Workflow `1.1.0` replaces `1.0.0`. A Run that was waiting on `1.0.0` cannot resume: cancel it and start again.

## Remote approval and automatic resume

`account-qualification` waits for the requester to resume. `account-qualification-auto-resume` is the same Workflow, except that an approval continues the Run. If the CRM write fails, the approval stays valid and the requester can retry the same payload in Studio.

To run it against a real EspoCRM and a real model, see the [live pilot](../../docs/guides/live-pilot-account-qualification.md).
