# Integrate a real provider into AAO

Golden path for an external developer. No provider-specific CLI.

1. Install the SDK candidate (`@aao/framework@0.1.0-alpha.9`) from qualified local tarballs.
2. `aao init my-project` or copy `examples/account-qualification`.
3. Set `AAO_EXECUTION_MODE=live` and complete CRM + Ollama configuration (`AAO_ESPOCRM_*`, `AAO_MODEL_PROVIDER=ollama`, `AAO_OLLAMA_*`). Partial live configuration is refused; it does not fall back to the fixture CRM or scripted model. Put the **actual** EspoCRM Account id in `AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS` and in the run input. Never put secrets in the Workflow, project manifest, or git.
4. Configure the model provider in trusted host code (`defineModelAdapter` / Ollama adapter). Workflows name only a `modelPolicyRef`.
5. Register Tools from `@aao/integration-espocrm` (`createEspoCrmTools`) and list the mutation Tool in `createAAO({ externalExecution })`.
6. `aao workflow validate` / `aao doctor --host dist/requester-host.js --trust-host`.
7. `aao run account-qualification --input examples/input.json --host dist/requester-host.js --trust-host --run-id run-001`.
8. Inspect the proposal (`aao approvals list`, `aao runs inspect`).
9. Resolve Approval as a **different** labelled reviewer: `aao approvals approve <id> --host dist/reviewer-host.js --trust-host`.
10. `aao resume run-001 --host dist/requester-host.js --trust-host` and verify the CRM record.

Authorized workstation procedure (EVO X3): [evo-x3-live-provider.md](evo-x3-live-provider.md).

## Friction observed

The largest adoption cost is **host composition**: Governance, durability, external-execution admission, model adapter, and provider credentials are all trusted TypeScript. The Workflow YAML stays small. That is intentional (authority cannot live in source) and is the main setup complexity.
