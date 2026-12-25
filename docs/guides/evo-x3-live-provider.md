# EVO X3 — live EspoCRM + Ollama verification

> Superseded by the one-command [live pilot](live-pilot-account-qualification.md). This page keeps the manual CLI steps.

This is the remaining live-provider gate (`SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED`). It is **not** a fixture run. Do not start this stack, pull models, or mutate CRM records unless this machine is explicitly authorized.

Use the existing proof and Compose file. Do not add another provider adapter.

## Preconditions on the EVO X3

- Node `>=22.23.4 <23` and pnpm `10.26.0`
- Docker authorized for a **disposable** EspoCRM instance
- Ollama already installed, or authorization to install it and pull one model
- A synthetic Account created in that EspoCRM (not production data)

## 1. Disposable EspoCRM

From a source checkout of this repository:

```sh
cd examples/account-qualification/deploy
docker compose -f espocrm.compose.yaml up -d
```

Follow [deploy/README.md](../../examples/account-qualification/deploy/README.md): create an API user limited to Account read/write, create a synthetic account, copy the **real Espo id**.

## 2. Environment (secrets stay on the machine)

```sh
export AAO_EXECUTION_MODE=live
export AAO_ESPOCRM_BASE_URL=http://127.0.0.1:8080
export AAO_ESPOCRM_API_KEY='…'          # never commit
export AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS='<espocrm-account-id>'
export AAO_MODEL_PROVIDER=ollama
export AAO_OLLAMA_BASE_URL=http://127.0.0.1:11434
export AAO_OLLAMA_MODEL='<already-pulled-model>'
```

Partial live configuration is refused. There is no fallback to the fixture CRM or the scripted model.

Put the same Account id in `examples/account-qualification/examples/input.json` for the live run. Do not download a model in this step unless that pull is authorized.

## 3. Execute the existing proof, not a substitute

```sh
cd /path/to/applied-ai-operations
pnpm build
pnpm --filter @aao/example-account-qualification build
# live path is the example's host with AAO_EXECUTION_MODE=live, not pnpm proof:account-qualification
# (that command is the fixture/SDK-consumer proof)

cd examples/account-qualification
pnpm aao doctor --host dist/requester-host.js --trust-host
pnpm aao run account-qualification --input examples/input.json --host dist/requester-host.js --trust-host --run-id live-001
pnpm aao approvals list
pnpm aao approvals approve <id> --host dist/reviewer-host.js --trust-host
pnpm aao resume live-001 --host dist/requester-host.js --trust-host
```

Confirm the EspoCRM Account changed exactly as approved. Record the Run id, Approval fingerprint, and provider outcome. Then stop Compose.

## 4. What not to do

- Do not point `AAO_ESPOCRM_BASE_URL` at production
- Do not treat `pnpm proof:account-qualification` (fixture CRM + scripted model) as this gate
- Do not publish, tag, or claim `SPRINT_35_LIVE_INTEGRATION_VERIFIED` from a fixture log
