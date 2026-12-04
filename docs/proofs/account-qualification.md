# CRM account qualification proof

`pnpm proof:account-qualification` packs SDK `0.1.0-alpha.8`, installs `@aao/framework` and optional `@aao/integration-espocrm` outside the monorepo, and runs the four-process qualification Workflow against a **file-backed fixture CRM** plus a **scripted model**.

That proves the governed path on independently installed artifacts. It does **not** prove live EspoCRM or live model inference. Bound proof: `378f0ca470d5adcfd639182907787517bdd7c40e`.

Live path (authorized disposable instance only):

```sh
export AAO_ESPOCRM_BASE_URL=http://127.0.0.1:8080
export AAO_ESPOCRM_API_KEY=...
export AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS=<espocrm-account-id>
export AAO_MODEL_PROVIDER=ollama
export AAO_OLLAMA_BASE_URL=http://127.0.0.1:11434
export AAO_OLLAMA_MODEL=<model>
```

See `examples/account-qualification/deploy/` for a disposable Compose file. Do not point AAO at production CRM data.
