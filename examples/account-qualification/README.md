# Account qualification

Governed EspoCRM Account qualification: retrieve evidence, bound model assessment, human Approval, exact mutation, read-back.

Default execution uses a **synthetic fixture CRM** and a **scripted model**. That is not live EspoCRM. The project manifest does not require live environment keys, so `aao doctor` can pass the fixture path. Configure `AAO_ESPOCRM_*` and `AAO_MODEL_PROVIDER=ollama` in the host environment only against an authorized disposable instance (names in `.env.example`).

```sh
npm run build
aao run account-qualification --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
```

Reviewer identity `demo.manager` is a labelled test principal, not an independent human.
