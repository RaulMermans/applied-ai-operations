# Durable account-update proof

Sprint 33 product proof: a simulated account update waits for human Approval, survives process exit, is decided by a different eligible reviewer, and resumes without duplicating the local draft.

The provider is **simulated**. External side effects remain unsupported.

## Independent installation

`pnpm proof:durable-framework` packs the SDK, installs `@aao/framework@0.1.0-alpha.6` through a loopback registry **outside** the monorepo, compiles `examples/durable-account-update`, and runs three CLI processes:

```text
aao run account-update --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001 --format json
aao approvals approve <approval-id> --host dist/reviewer-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
aao resume run-001 --host dist/requester-host.js --trust-host --format json
```

Process A must exit `WAITING_FOR_APPROVAL`. Process B attributes the decision to `demo.manager`. Process C completes. The second resume stays `COMPLETED` and `.aao/simulated-provider/drafts.json` still has one draft.

## Host boundary

`src/requester-host.ts` attests `demo.analyst`. `src/reviewer-host.ts` attests `demo.manager`. CLI flags cannot manufacture either identity. Both hosts share the same Tool and deterministic executor registrations so the host-bindings fingerprint matches.

## Not claimed

Exactly-once external IO, multi-host writers, real CRM mutation, Studio UI.
