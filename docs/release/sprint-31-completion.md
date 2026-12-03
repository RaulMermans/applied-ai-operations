# Sprint 31 implementation and qualification record

Implementation baseline: clean `origin/main` at `0f3d386a858e8e7f1955c485fe52763cbf2264ad`. The qualified Local V1 commit `6e4d46a821419116c5049420899309ec9757a8ea` is its ancestor. The fetched main contains merges for Sprint 30 and the RE:VERSE Sprint 0 spike; Sprint 31 branches from main without changing the other checkout.

Fresh baseline, before Sprint 31 edits, on Node 20.20.2 and pnpm 10.26.0:

- `pnpm check`: 217 test files, 2,984 tests passed; Foundation Eval 35/35; adapter conformance PASS.
- `pnpm release:verify:local-v1`: `LOCAL_V1_READY` including core checks, proof smokes, security, Local V1 consumer, benchmark, pack inventory, docs, and clean Git postflight.
- An initial sandbox-only `pnpm check` had 57 child-process `EPERM` failures. The permission-adjusted rerun above passed; no tests were weakened.

Sprint 31 stages 17 synchronized `0.1.0-alpha.1` packages rooted at `@aao/framework`, with a strict archive inventory, secret scan, compiled declaration and export checks, source-bound hashes, and external npm and pnpm consumers. The independently installed examples prove authorized read-only execution, denial with no extra handler call, human Approval wait, self-approval refusal, approved local draft continuation, and rejection with no draft. The installed CLI validates and compiles a Workflow file and runs adapter conformance. The local draft and account provider are simulated and in memory.

After the AI SDK 6 compatibility correction, `pnpm check` passed again: 218 test files, 2,987 tests, Foundation Eval 35/35, and adapter conformance PASS. Two local packaging runs produced byte-identical hashes for all 17 tarballs. The npm and pnpm loopback consumers passed. A Node 22 negative npm install failed with `EBADENGINE`, as the documented `>=20.20.0 <21` contract requires. A manual external `npm install /absolute/path/to/sdk/*.tgz` also succeeded. These are engineering runs; the clean committed release-verifier result is recorded separately in the ignored report.

The clean committed revision must be qualified with `pnpm release:verify:sdk`. Its ignored `docs/release/out/sdk-verify.json` is the authoritative run evidence and must report `AAO_SDK_RELEASE_CANDIDATE_READY` for that exact HEAD. Tarball hashes and the complete package graph are in the adjacent `sdk/manifest.json`. A stale report, dirty source, failed gate, or modified artifact cannot prove readiness.

Open publication prerequisites: verify `@aao` npm scope control and publishing rights, then make a separate authorized release decision. AI SDK 6 is pinned to keep the tested model adapter on the supported Node 20 runtime; live provider inference is not proven. No public package, GitHub Release, remote tag, deployment, persistent Framework Approval, external side effect, or Studio implementation is part of this sprint.

Security review before publication: a manual `npm audit --omit=dev --json` on an isolated npm consumer on 2026-12-03 reported 22 package-level findings (19 high, 3 low), including transitive propagation from Zod 3.25.76 and MCP SDK 1.30.0. Several MCP advisories concern HTTP/OAuth surfaces outside AAO's supported local stdio path, but that does not prove the installed dependency closure risk-free. This advisory result is recorded for a separate remediation decision; the Sprint 31 gate checks package integrity and existing security proofs, not a zero-advisory policy. No production-readiness claim follows from a technical SDK verdict.
