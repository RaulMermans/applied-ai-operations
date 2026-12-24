# ADR-047: SDK release candidate distribution

Status: accepted for Sprint 31 implementation, pending final qualification.

Renumbered from ADR-036 in Sprint 40. Two records shared that number; ADR-036 remains the [RE:VERSE application boundary](ADR-036-reverse-application-boundary.md), which other documents cite.

This extends [ADR-035](ADR-035-local-v1-source-distribution.md): its source-distribution decision remains historical Local V1 evidence; this ADR decides the later independent SDK candidate.

AAO will distribute a synchronized `0.1.0-alpha.1` prerelease closure rooted at `@aao/framework`. The 17 source packages remain private and retain workspace references. Staging rewrites metadata and includes only compiled files, declarations, docs, license, and the MCP conformance server asset. The framework is the supported developer API; transitive packages are implementation dependencies.

The release verifier reuses Local V1 qualification, applies strict archive inventory, checks a Git-bound integrity manifest, then installs the actual artifacts through a disposable loopback registry into a clean npm consumer. AAO Core remains the sole execution authority. No external registry receives packages.

This keeps internal package boundaries and avoids a second bundled runtime. Optional integrations stay out of the initial closure. The model-runtime pins AI SDK 6.0.0 as a runtime dependency: it retains the tested adapter API while declaring Node 18+ support. The previous AI SDK 7 dependency declared Node 22+ and broke strict Node 20 installation. No arbitrary dynamic loading or alternate CLI path is introduced.

Future publication requires npm scope ownership verification and a separately authorized publish decision.
