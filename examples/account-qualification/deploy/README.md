# Disposable EspoCRM

This Compose file is a local test instance for synthetic account records. It is not a production deployment.

1. Start only on a host that authorized this disposable stack.
2. Create an API user with read/write on Account only.
3. Create synthetic accounts (`acc001` style names are Espo IDs assigned by Espo; copy the real id into `AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS`).
4. Put the API key in the environment. Never commit it.
5. Point `AAO_ESPOCRM_BASE_URL` at `http://127.0.0.1:8080`.

`pnpm pilot:live` does all of this by itself. See the [live pilot](../../../docs/guides/live-pilot-account-qualification.md).
