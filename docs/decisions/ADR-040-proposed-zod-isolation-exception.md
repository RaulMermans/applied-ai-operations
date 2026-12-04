# ADR-040 (proposed): Narrow Zod 4 host-global initialization exception

Status: **proposed**. Not accepted. This ADR must not be treated as an approved isolation-contract change.

Sprint 32B reproduced patched Zod 4.6.6 and 4.6.7 initialization: every supported v4/mini/core import path defines enumerable, writable, configurable `globalThis.__zod_globalConfig` and `globalThis.__zod_globalRegistry`. Zod 3.25.76 adds neither. AAO does not call `z.config` or `z.globalRegistry`. The live document-integration proof still forbids every new `globalThis` key. Option A is exhausted. Option B is the only remaining defensible path to a patched distributed Zod, but it changes a canonical isolation invariant and therefore requires explicit maintainer approval before any live test or dependency change.

## Context

The Sprint 23C isolation contract exists to prevent PDF.js/host polyfill injection, built-in mutation, false capability detection, `process.env` mutation, and cross-application contamination. Its current test also rejects *any* new `globalThis` property, regardless of origin.

Patched Zod 4 stores process-wide configuration and a schema registry on `globalThis` at module evaluation. Threat tests show `z.config({ customError })` changes parse diagnostics for unrelated schemas in the same process, and `z.globalRegistry.add(schema, { id })` strongly retains schemas by id. That is real cross-application interference *if* trusted host code uses those APIs. It is not equivalent to a prototype polyfill: the keys are Zod-owned, not Iterator/DOM shims, and they do not alter built-ins.

AAO currently uses local schema objects only. Untrusted workflow, model, MCP, and checkpoint inputs never reach `z.config` or the registry. AAO still does not claim protection against arbitrary malicious code with full host-process authority.

## Decision requested (not taken)

If maintainers approve this ADR, Sprint 32B follow-up may:

1. Allow **only** `__zod_globalConfig` and `__zod_globalRegistry` as new `globalThis` own properties, and only when they match the verified Zod 4.6.6+ descriptors (object / `$ZodRegistry`, enumerable, writable, configurable).
2. Keep every other isolation assertion: no other new keys or symbols, no Iterator/process.env/prototype mutation, no PDF.js host contamination, no application data in the registry, no `z.config` use in AAO production sources.
3. Migrate canonical Zod imports to a patched 4.x release that still satisfies those descriptors.
4. Keep the Zod 3 compatibility subpath forbidden as remediation.

Until that approval, canonical schemas remain on Zod 3.25.76. `GHSA-mrhx-c7xc-m3w5` remains a publication blocker. Resource-boundary bounds and the schema corpus are independent and already landed.

## Proposed live test contract (not adopted)

Replace the current `newKeysAfterImport === []` assertion with a helper equivalent to:

```
const allowedZodKeys = new Set(["__zod_globalConfig", "__zod_globalRegistry"]);
const unexpected = added.filter((key) => !allowedZodKeys.has(key));
assert.deepStrictEqual(unexpected, []);
for (const key of added) {
  assert.ok(allowedZodKeys.has(key));
  // exact descriptor/version checks against the reviewed Zod release
}
```

Negative cases that must remain failing:

- Any other new `globalThis` key, including `__unexpected_polyfill`.
- Either Zod key with a non-matching descriptor or constructor.
- Iterator, `process.env`, or prototype mutation.
- `z.config` / `globalRegistry` usage in `packages/*/src`.

Do not hide the properties by capturing the baseline after importing Zod. Do not delete or reset the registry during execution. Do not wildcard-allow `__zod_*`.

## Rejected alternatives in this sprint

- **Option A:** no patched v4/mini/core import avoids the globals. Reproduced on 4.6.6 (lockfile) and 4.6.7 (packed).
- **Option C:** a validation worker for every schema parse adds IPC without removing the need for host-side Zod in Framework/CLI.
- **Option D:** replacing Zod is a separate architecture decision, not a 32B remediation.

## Consequences if approved later

The isolation contract becomes more specific and still fails closed on unexpected globals. The remaining risk is trusted-host misuse of Zod global APIs and unbounded registry retention. AAO must keep the source scan that forbids `z.config` and `globalRegistry`, plus interference tests.

## Consequences while proposed

The live isolation proof is unchanged. Distributed Zod remains unpatched. Independent 32B work (corpus, bounds, proposed contract, threat reproduction) does not authorize publication.
