# Local V1 versioning policy

AAO distinguishes several version identities. They are not interchangeable.

| Identity | What it versions | Compatibility rule |
| --- | --- | --- |
| Repository Local V1 label | The source release candidate | Documented in [release notes](./local-v1-release-notes.md). Not an npm version. |
| npm `package.json` `version` in the source | Unused while packages are `private: true` at `0.0.0`. The packed files get the release version | Do not increment to imply publication. |
| `AAO_FRAMEWORK_API_VERSION` | Public `@aao/framework` value exports | Integer. Adding/removing a root export is deliberate; a breaking change needs an ADR or migration note. |
| `AAO_ADAPTER_CONTRACT_VERSION` | Adapter envelope | Integer. Independent of npm. |
| Tool `id@version` | Exact Tool refs | No `latest`. A spec change is a new version. |
| Capability Pack `id@version` | Pack manifests | Exact SemVer. Workflow `planFingerprint` is pinned. |
| Workflow plan fingerprint | SHA-256 of the compiled plan | Silent graph changes change the fingerprint. |
| Company Manifest `schemaVersion` | `CompanyManifestV1` | Integer schema, not a marketing version. |
| Adapter conformance version | Conformance suite | Reports that are not complete cannot PASS. |
| Store version | Records in a file store or a Postgres database | Exact. AAO refuses any other version ([ADR-055](../decisions/ADR-055-store-version.md)). |
| Eval dataset / baseline versions | Foundation gate | Baselines are human-reviewed and never auto-updated. |

There is no monorepo release-management platform. Changing a public Framework export, a Tool spec, a Pack pin, or an Eval baseline is a reviewed source change in this repository.

## Sprint 31 SDK release candidate

Sprint 32 changes the distributable project and CLI contents, so its local candidate is a new synchronized release set, `0.1.0-alpha.2`. The Sprint 31 `0.1.0-alpha.1` evidence remains historical. Source manifests remain private at `0.0.0`; qualification must bind packed `alpha.2` artifacts to a clean commit. The Framework root API version remains 1 because the project API is an additive explicit subpath.

Sprint 32A assigns the dependency and bounded-validation candidate `0.1.0-alpha.3`. Its security status is blocked pending Zod remediation and current installed-runtime audits. The `alpha.2` record above remains historical.

Sprint 32B assigned `0.1.0-alpha.4` for schema bounds and JSON-safety exports while remaining on Zod 3. After ADR-040 acceptance, the patched Zod 4.6.7 closure is `0.1.0-alpha.5`. Sprint 33 assigns `0.1.0-alpha.6` because `@aao/durability` joins the Framework distribution graph and the public root gains `createFileDurabilityStore`. Sprint 34 assigns `0.1.0-alpha.7` for governed external execution. Sprint 35 assigns `0.1.0-alpha.8` for Approval-to-operation binding, truthful confirmation evidence, and the optional EspoCRM integration. Sprint 39 assigns `0.1.0-alpha.9` because the packed Framework CLI Studio entry and optional Studio archives differ from that artifact set. The `alpha.8` and earlier records remain historical.

## Release candidates

Sprint 47 assigns `1.0.0-rc.1`. The npm tag follows from the version: `rc` for a release candidate, `latest` for `1.0.0`. `npmTag` in `scripts/sdk-package.mjs` is the only place that decides it, so a release candidate cannot be published as `latest`. A project manifest accepts `alpha`, `rc`, and final versions, always exact.

The [store version](../decisions/ADR-055-store-version.md) is a separate number. It goes up whenever a process of the previous version must not write any more.

Distributable packages use a synchronized staged prerelease version, `0.1.0-alpha.1`. Source `package.json` versions stay at `0.0.0` and private. The SDK pack builder writes exact `0.1.0-alpha.1` dependencies for every internal edge in the 17-package Framework closure. It does not change Tool refs, Capability Pack pins, adapter contract versions, or workflow fingerprints. Future prereleases increment the alpha number as one release set; a breaking façade change still needs an ADR or migration note. See [distribution contract](sdk-distribution.md).
