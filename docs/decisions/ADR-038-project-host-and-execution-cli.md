# ADR-038: Project metadata and explicit trusted host

Status: provisional implementation; release qualification pending.

AAO projects use `aao.project.json` schema version 1. The manifest contains an exact Framework prerelease version, a project identifier, a compiled local JavaScript host entry, exact Workflow ID/version/source registrations, and names of required environment keys, integrations, and models. It contains no executable code, credentials, permissions, principals, Tool definitions, or model output. `@aao/framework/project` is the reusable metadata and static inspection API; the CLI renders it.

Static `doctor` and `workflow list` parse and compile registered Workflow data through the canonical DSL. They never import a host. Project-relative paths reject traversal, remote schemes, and symlinks. `NOT_VERIFIED` means host registration or execution authority has not been proven. Missing required files or configuration are `BLOCKED`.

Trusted operations require both `--host <entry>` and `--trust-host`. The selected path must exactly match the manifest, resolve to a local `.js` file without path symlinks, and export `createProjectHost()`. The returned object supplies an existing `createAAO()` app plus exact Workflow ID/version/source registrations. The CLI compares all registrations to the manifest before execution. The code runs with the invoking process's authority; this is explicit trust selection, not isolation or authentication. A demo host may provide a demo principal only when labelled as such. Production hosts must resolve authenticated principals inside trusted code; CLI flags, Workflow data, and input JSON cannot grant authority.

`aao run` validates a bounded project-relative JSON object, compiles the registered Workflow through the canonical DSL, prepares it through the host's Framework app, and calls the existing Runtime. It reports Runtime status and failure codes, with approval waits as waits. Process-local approval state does not survive CLI termination. Sprint 33 owns persistence and cross-process continuation. Studio can later consume project inspection and Workflow registry values without parsing CLI text.

Node 20 is end of life. The next candidate narrows its qualified runtime to Node 22.23.4 through Node 22.x. Node 24 remains a possible later qualification target. This changes installation contracts and requires independent consumer verification; no machine-global runtime is modified.
