# Studio and approvals

This walks through every page of Studio with the account qualification example. For a first look, use the [quickstart](../framework/quickstart.md).

Provenance: **persisted local records, fixture CRM, scripted model**. This is not live EspoCRM or Ollama.

## Commands

```sh
pnpm --filter @aao/studio build
pnpm --filter @aao/control-plane build
AAO_EXECUTION_MODE=fixture pnpm aao studio --project examples/account-qualification --port 4000
```

1. Open `http://127.0.0.1:4000/studio`.
2. Paste `AAO_STUDIO_OPERATOR_TOKEN` (viewer) to inspect, or the requester/reviewer tokens printed on stdout for mutations.
3. Overview: pending Approvals and unresolved external actions if any exist in the durability root.
4. Integrations: EspoCRM remains `NOT_VERIFIED` / blocked without a live probe.
5. Workflows: open `account-qualification`. Use Architecture, then Governance. Search a node. Fit has no 82% floor.
6. Start a run as the requester with `{"accountId":"acc001","scenario":"well_supported"}`.
7. Sign in as the reviewer. Open the Approval. The business change is shown first, followed by the case workspace the Run produced. Approve, or select **Edit proposal** to correct an allowed field: Studio shows the exact change, asks for a reason, and only the corrected proposal can execute. Rejecting also asks for a reason.
8. Sign in as the original requester. Resume. Inspect the journaled external action.
9. Unresolved path: open a run whose journal outcome is `unknown`. Resume must stay unavailable. Do not treat that as retryable.
10. Evaluation Lab: filter expected safety denials. Running the suite is not execution authority.

Sign out. Ctrl+C stops the process.
