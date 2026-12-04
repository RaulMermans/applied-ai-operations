# Governed CRM account-status proof

`pnpm proof:external-execution` packs the SDK, installs `@aao/framework@0.1.0-alpha.7` through a loopback registry **outside** the monorepo, compiles `examples/governed-crm-update`, starts a separate HTTP account service with its own JSON state file, and runs four CLI processes.

The provider is a reference test service. Synthetic account `account-001` starts as `pending`. No production CRM, customer records, or public credentials are used.

```text
aao run crm-account-status --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals list --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
aao runs inspect run-001 --format json
```

| Process | Expected |
| --- | --- |
| A request | `WAITING_FOR_APPROVAL`; account still `pending`; mutations `0` |
| B review | `approved` by `demo.manager`; account still `pending` |
| C execute | `COMPLETED`; account `verified`; mutations `1` |
| D duplicate resume | `COMPLETED`; mutations still `1`; inspection `outcome.status = confirmed` |
