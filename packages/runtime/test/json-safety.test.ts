import { describe, expect, it } from "vitest";
import { cloneJsonValue, isJsonSafe } from "../src/json-safety.js";

describe("isJsonSafe", () => {
  it("rejects oversized and deep values before schema validation", () => {
    expect(isJsonSafe(Array(100_001).fill(null))).toBe(false);
    let deep: unknown = null;
    for (let i = 0; i < 65; i++) deep = { nested: deep };
    expect(isJsonSafe(deep)).toBe(false);
  });

  it("rejects cycles and accessors without invoking user code", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(isJsonSafe(cycle)).toBe(false);
    let calls = 0;
    const accessor = Object.defineProperty({}, "secret", { enumerable: true, get() { calls++; return "value"; } });
    expect(isJsonSafe(accessor)).toBe(false);
    expect(calls).toBe(0);
  });
  it.each([null, "s", 1, true, false, [1, "a", null], { a: 1, b: { c: [true, null] } }])(
    "accepts %j",
    (value) => {
      expect(isJsonSafe(value)).toBe(true);
    },
  );

  it("rejects undefined", () => expect(isJsonSafe(undefined)).toBe(false));
  it("rejects a function", () => expect(isJsonSafe(() => 1)).toBe(false));
  it("rejects a function nested in an object", () => expect(isJsonSafe({ fn: () => 1 })).toBe(false));
  it("rejects a Date instance", () => expect(isJsonSafe(new Date())).toBe(false));
  it("rejects a Date instance nested in an object", () => expect(isJsonSafe({ when: new Date() })).toBe(false));
  it("rejects a class instance", () => {
    class Custom {}
    expect(isJsonSafe(new Custom())).toBe(false);
  });
  it("rejects a Map", () => expect(isJsonSafe(new Map())).toBe(false));
  it("rejects a Set", () => expect(isJsonSafe(new Set())).toBe(false));

  it("rejects NaN", () => expect(isJsonSafe(Number.NaN)).toBe(false));
  it("rejects Infinity", () => expect(isJsonSafe(Number.POSITIVE_INFINITY)).toBe(false));
  it("rejects -Infinity", () => expect(isJsonSafe(Number.NEGATIVE_INFINITY)).toBe(false));
  it("rejects a non-finite number nested in an object or array", () => {
    expect(isJsonSafe({ a: Number.NaN })).toBe(false);
    expect(isJsonSafe([1, Number.POSITIVE_INFINITY])).toBe(false);
  });
});

describe("cloneJsonValue", () => {
  it("deep clones without sharing references", () => {
    const original = { nested: { a: 1 } };
    const cloned = cloneJsonValue(original);
    cloned.nested.a = 2;
    expect(original.nested.a).toBe(1);
  });
});
