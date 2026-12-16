# Hosted Studio demonstration on Cloud Run

The root Dockerfile runs an explicitly separate, **read-only** Studio instance using canonical synthetic fixtures. It does not initialize a trusted project, load a live model or CRM, execute workflows, resolve approvals, run evaluations, or register operator-token login routes. Visitors inspect existing workflow, run, governance and evaluation evidence. There is no visitor database, mutable shared project, or session persistence; cold starts simply rebuild the fixture view. It is not a hosted production control plane or live-provider qualification.

Local Studio and its loopback checks remain unchanged. The hosted entrypoint requires AAO_HOSTED_DEMO=1, set by the Dockerfile; it listens on 0.0.0.0 using PORT. Do not mount real project data or inject live provider credentials into this service. Use a dedicated runtime service account with no project-level roles or secrets.

[Open the public Studio](https://applied-ai-operations-870674884609.europe-southwest1.run.app/studio) · [Service readiness](https://applied-ai-operations-870674884609.europe-southwest1.run.app/health/ready)

The GitHub workflow builds and smoke-tests the container. Cloud Build handles deployment separately.

## Verify the image

From the repository root:

```sh
docker build -t aao-cloud-demo .
docker run --rm -p 127.0.0.1:8080:8080 aao-cloud-demo
```

Open http://127.0.0.1:8080/studio. The UI should open directly as an inspection-only visitor. In another terminal:

```sh
curl -fsS http://127.0.0.1:8080/health/ready
curl -fsS http://127.0.0.1:8080/api/v1/studio/session
curl -fsS http://127.0.0.1:8080/api/v1/studio/overview
curl -i -X POST http://127.0.0.1:8080/api/v1/studio/session -H 'Content-Type: application/json' -d '{}'
```

The POST must return 404 or 405. Run pnpm check for existing local regression coverage and pnpm exec vitest run apps/control-plane/test/hosted-demo.test.ts for the hosted boundary.

## Existing Cloud Build trigger

Set Dockerfile path to /Dockerfile (repository root), build context to root, branch to main. Cloud Build builds and pushes the image and updates the existing service. Suggested initial Cloud Run settings: port 8080, Madrid (europe-southwest1), request-based billing, minimum instances 0, maximum 1, 1 vCPU and 512 MiB RAM. Increase RAM only if measurement warrants it. Check build and service logs and actual billed usage; scaling settings are not a spending cap.

Keep Cloud Run authentication required for initial validation. After the CI and authenticated deployment smoke checks pass, explicitly opt in to public access if desired. Share the service URL or its /studio path. No access token or secret should be embedded in the link.

## Boundaries

This is intentionally read-only, not a workflow execution sandbox. No per-visitor runtime isolation is needed because the HTTP surface has no operational writes or user-owned data. The image retains the workspace dependency tree and fixture files for reproducibility; image size and cold-start performance still require measurement. Keep the public service isolated from production resources.
