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
