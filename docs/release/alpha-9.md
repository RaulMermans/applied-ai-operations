# AAO 0.1.0-alpha.9

The developer alpha packages the TypeScript SDK and `aao` CLI, plus the optional Studio frontend and control plane. The SDK has 18 packages. Studio adds two. All use the MIT license and support Node.js 22 from 22.23.4.

- Compile deterministic workflows, inspect policy decisions and trace evidence, and persist approval waitpoints on a single host. The fixture examples run without provider credentials.
- Explore the operational request and its approval in the [read-only Studio demo](https://applied-ai-operations-870674884609.europe-southwest1.run.app/studio). The evaluation view displays the approved offline baseline.
- Install the compiled GitHub release bundle or build a checkout using the [quickstart](../../README.md#quickstart). The [distribution guide](public-npm.md) documents the separate public registry verification.
- Live CRM/model qualification and multi-host coordination are outside this release. The security checks cover the distributed tarballs and installed dependency graphs. See the [security policy](../../SECURITY.md) for reporting and the [capability inventory](../capabilities.md) for runtime boundaries.
