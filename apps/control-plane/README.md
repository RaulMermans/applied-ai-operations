# @aao/control-plane

Optional local Fastify host for operator inspection and AAO Studio. It is not part of the `@aao/framework` archive closure and must not be required to execute Workflows.

`aao studio` resolves `@aao/control-plane/studio` at runtime. Compiled Studio assets come from the optional `@aao/studio` package or, in this repository, `apps/studio/dist`.

`aao-hosted` serves the same Studio to several people, with OpenID Connect sign-in, roles, tenants, and API keys ([guide](https://github.com/raulmermans/applied-ai-operations/blob/main/docs/guides/hosted-installation.md)). It also needs `@aao/durability-postgres` and at least one `@aao/worker`. Local Studio uses none of this.
