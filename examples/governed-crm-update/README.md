# Governed CRM account status

Independently installed proof that a governed `external_side_effect` Tool can mutate a separate HTTP account system only after an eligible human Approval of the exact action.

The provider is a **reference test service** with synthetic data. It is not a production CRM.

```sh
AAO_REFERENCE_CRM_URL=http://127.0.0.1:<port> npm run build
aao run crm-account-status --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
```
