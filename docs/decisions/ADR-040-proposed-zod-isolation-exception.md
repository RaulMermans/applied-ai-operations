# ADR-040: Narrow Zod 4 host-global initialization exception

Status: **accepted** (2026-12-04 Europe/Madrid). Maintainer approval: Raul, following Sprint 32B Option B.

Sprint 32B reproduced patched Zod 4.6.6 and 4.6.7 initialization: every supported v4/mini/core import path defines enumerable, writable, configurable `globalThis.__zod_globalConfig` and `globalThis.__zod_globalRegistry`. Option A is exhausted. This ADR is the Option B isolation-contract change that allows a patched distributed Zod.

## Context

The Sprint 23C isolation contract exists to prevent PDF.js/host polyfill injection, built-in mutation, false capability detection, `process.env` mutation, and cross-application contamination. Its original test rejected *any* new `globalThis` property, regardless of origin.

Patched Zod 4 stores process-wide configuration and a schema registry on `globalThis` at module evaluation. Threat tests show `z.config({ customError })` changes parse diagnostics for unrelated schemas in the same process, and `z.globalRegistry.add(schema, { id })` strongly retains schemas by id. That is real cross-application interference *if* trusted host code uses those APIs. It is not equivalent to a prototype polyfill: the keys are Zod-owned, not Iterator/DOM shims, and they do not alter built-ins.

AAO uses local schema objects only. Untrusted workflow, model, MCP, and checkpoint inputs never reach `z.config` or the registry. AAO still does not claim protection against arbitrary malicious code with full host-process authority.

## Decision

1. Allow **only** `__zod_globalConfig` and `__zod_globalRegistry` as new `globalThis` own properties, and only when they match the verified Zod 4.6.6+ descriptors (object / `$ZodRegistry`, enumerable, writable, configurable).
2. Keep every other isolation assertion: no other new keys or symbols, no Iterator/process.env/prototype mutation, no PDF.js host contamination, no application data in the registry, no `z.config` use in AAO production sources.
3. Canonical Zod imports use a patched 4.x release that still satisfies those descriptors. The current pin is `zod@^4.6.7`.
4. The Zod 3 compatibility subpath remains forbidden as remediation.

## Live test contract

Replace the previous `newKeysAfterImport === []` assertion with:

```
const allowedZodKeys = new Set(["__zod_globalConfig", "__zod_globalRegistry"]);
const unexpected = added.filter((key) => !allowedZodKeys.has(key));
assert.deepStrictEqual(unexpected, []);
for (const key of added) {
  // exact descriptor/version checks against the reviewed Zod release
}
```

Negative cases that must remain failing:

- Any other new `globalThis` key, including `__unexpected_polyfill`.
- Either Zod key with a non-matching descriptor or constructor.
- Iterator, `process.env`, or prototype mutation.
- `z.config` / `globalRegistry` usage in `packages/*/src`.

Do not hide the properties by capturing the baseline after importing Zod. Do not delete or reset the registry during execution. Do not wildcard-allow `__zod_*`.

## Rejected alternatives

- **Option A:** no patched v4/mini/core import avoids the globals.
- **Option C:** a validation worker for every schema parse adds IPC without removing the need for host-side Zod in Framework/CLI.
- **Option D:** replacing Zod is a separate architecture decision.

## Consequences

The isolation contract is more specific and still fails closed on unexpected globals. Remaining risk is trusted-host misuse of Zod global APIs and unbounded registry retention. AAO keeps the source scan that forbids `z.config` and `globalRegistry`, plus interference tests. Publication still requires a fresh installed-runtime security gate after this migration.
