# Studio distribution security inventory

SDK runtime advisories remain `pnpm release:verify:security` (`SDK_SECURITY_PASS`). That gate does **not** inspect compiled Studio assets.

Complete Studio distribution coverage is `pnpm release:verify:studio-security`. It reuses the packed SDK and Studio tarballs and writes ignored evidence under `docs/release/out/studio-security/`.

## What it covers

| Surface | How |
| --- | --- |
| Installed SDK dependencies | Isolated `npm install` of the 18 SDK tarballs plus optional Studio archives, then `npm audit --omit=dev` |
| Installed control-plane dependencies | Same closure; Fastify/Zod and `@aao/*` production packages are listed |
| Worker and Postgres packages | `@aao/worker`, `@aao/durability-postgres`, and the `pg` driver must be in the same installed closure, so the audit covers them |
| Frontend runtime embedded in compiled assets | Packed `@aao/studio` JS is hashed and scanned for React / react-dom signatures. React must **not** appear as an installed npm package in the consumer |
| Licenses / notices | MIT/ISC texts read from the workspace copies of `react`, `react-dom`, `scheduler`, `lucide-react`, `fastify`, and `zod` when present |
| Artifact hashes and source revision | SHA-256 of both manifests, each packed file from those manifests, and `git rev-parse HEAD` with a clean worktree |

## Verdicts

- `AAO_STUDIO_SECURITY_PASS` — current matching evidence, zero npm advisories, React detected in assets and not installed
- `AAO_STUDIO_SECURITY_BLOCKED` — unresolved advisories
- `AAO_STUDIO_SECURITY_NOT_VERIFIED` — missing, stale (>24h), mismatched, or incomplete evidence

There is no automatic exception path and no separate security product.

## Limitations (classified)

- The frontend scan is a packed-asset signature check, not a CycloneDX SBOM platform.
- `lucide-react` may be tree-shaken to used icons only; absence of the `lucide` string is residual, not a blocker.
- Workspace `pnpm audit` (dev tools, Vite) is out of scope for this installed-runtime verdict.
