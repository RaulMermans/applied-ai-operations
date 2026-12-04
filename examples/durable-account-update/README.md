# Durable account update

Independently installed proof that a governed account-update Workflow can wait for Approval, survive process exit, receive a reviewer decision in a new process, and resume without duplicating the simulated local draft.

The business provider is **simulated**. External side effects remain unsupported.

```sh
npm run build
aao run account-update --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
```
