import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const zod4 = join(repoRoot, "node_modules/.pnpm/zod@4.6.6/node_modules/zod/index.js");
const zod4Mini = join(repoRoot, "node_modules/.pnpm/zod@4.6.6/node_modules/zod/mini/index.js");
const zod4Core = join(repoRoot, "node_modules/.pnpm/zod@4.6.6/node_modules/zod/v4/core/index.js");
const zod3 = join(repoRoot, "node_modules/.pnpm/zod@3.25.76/node_modules/zod/index.js");

function probe(specifier: string): { added: string[]; descriptors: Record<string, { enumerable: boolean; writable: boolean; configurable: boolean; valueType: string; ctor: string | null }> } {
  const script = `
const keysBefore = new Set(Object.getOwnPropertyNames(globalThis));
const symbolsBefore = new Set(Object.getOwnPropertySymbols(globalThis));
const envBefore = { ...process.env };
const iteratorBefore = Object.getOwnPropertyDescriptor(globalThis, "Iterator");
const objectProtoBefore = Object.getOwnPropertyDescriptor(Object.prototype, "toString");
await import(${JSON.stringify(specifier)});
await import(${JSON.stringify(specifier)});
const added = Object.getOwnPropertyNames(globalThis).filter((k) => !keysBefore.has(k)).sort();
const symbolsAdded = Object.getOwnPropertySymbols(globalThis).filter((s) => !symbolsBefore.has(s));
const envChanged = JSON.stringify({ ...process.env }) !== JSON.stringify(envBefore);
const iteratorUnchanged = JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "Iterator")) === JSON.stringify(iteratorBefore);
const objectProtoUnchanged = JSON.stringify(Object.getOwnPropertyDescriptor(Object.prototype, "toString")) === JSON.stringify(objectProtoBefore);
const descriptors = {};
for (const key of added) {
  const d = Object.getOwnPropertyDescriptor(globalThis, key);
  descriptors[key] = { enumerable: d.enumerable, writable: d.writable, configurable: d.configurable, valueType: typeof d.value, ctor: d.value?.constructor?.name ?? null };
}
console.log(JSON.stringify({ added, symbolsAdded: symbolsAdded.map(String), envChanged, iteratorUnchanged, objectProtoUnchanged, descriptors }));
`;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }));
}

describe("Patched Zod 4 host-global initialization (Sprint 32B reproduction)", () => {
  it("is present in the workspace lockfile as 4.6.6", () => {
    expect(existsSync(zod4)).toBe(true);
    expect(existsSync(zod3)).toBe(true);
  });

  it("Zod 3.25.76 does not add host globals", () => {
    const result = probe(zod3);
    expect(result.added).toEqual([]);
  });

  it.each([
    ["classic", zod4],
    ["mini", zod4Mini],
    ["core", zod4Core],
  ])("Zod 4.6.6 %s adds exactly __zod_globalConfig and __zod_globalRegistry", (_label, specifier) => {
    const result = probe(specifier);
    expect(result.added).toEqual(["__zod_globalConfig", "__zod_globalRegistry"]);
    expect(result.descriptors.__zod_globalConfig).toMatchObject({ enumerable: true, writable: true, configurable: true, valueType: "object", ctor: "Object" });
    expect(result.descriptors.__zod_globalRegistry).toMatchObject({ enumerable: true, writable: true, configurable: true, valueType: "object", ctor: "$ZodRegistry" });
  });

  it("z.config from one import changes parse diagnostics for unrelated schemas in the same process", () => {
    const script = `
import * as z from ${JSON.stringify(zod4)};
const schema = z.string();
const before = schema.safeParse(1);
const unread = schema.safeParse(1);
const eagerBefore = before.error.issues[0].message;
z.config({ customError: () => "APP_A_CUSTOM" });
const afterUnread = unread.error.issues[0].message;
const after = schema.safeParse(1);
z.globalRegistry.add(schema, { id: "tenant-a" });
console.log(JSON.stringify({
  eagerBefore,
  afterUnread,
  after: after.error.issues[0].message,
  registryHasTenant: z.globalRegistry._idmap.has("tenant-a"),
  configIsGlobalThis: z.config() === globalThis.__zod_globalConfig,
  registryIsGlobalThis: z.globalRegistry === globalThis.__zod_globalRegistry,
}));
`;
    const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" }));
    expect(result.eagerBefore).not.toBe("APP_A_CUSTOM");
    expect(result.after).toBe("APP_A_CUSTOM");
    expect(result.afterUnread).toBe("APP_A_CUSTOM");
    expect(result.registryHasTenant).toBe(true);
    expect(result.configIsGlobalThis).toBe(true);
    expect(result.registryIsGlobalThis).toBe(true);
  });
});
