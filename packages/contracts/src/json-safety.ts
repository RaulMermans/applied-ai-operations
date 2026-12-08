import type { JsonValue } from "./common.js";

/** Shared traversal bounds for untrusted JSON before schema parse or clone. */
export const JSON_SAFETY_LIMITS = Object.freeze({
  maxDepth: 64,
  maxValues: 100_000,
  maxTextUnits: 16_000_000,
});

/**
 * A deliberately strict JSON-safety check used at AAO trust boundaries.
 * `JSON.stringify`-based cloning is not enough on its own: `Object.entries`
 * on a `Date`, a `Map`, or a class instance without own enumerable properties
 * can look like an empty plain object. This function checks each object's
 * prototype explicitly and bounds depth, value count, and aggregate text
 * before any schema parse can allocate an unbounded result.
 */
export function isJsonSafe(value: unknown): value is JsonValue {
  const { maxDepth, maxValues, maxTextUnits } = JSON_SAFETY_LIMITS;
  const stack: Array<{ value: unknown; depth: number; leave?: boolean }> = [{ value, depth: 0 }];
  const ancestors = new Set<object>();
  let visited = 0;
  let textUnits = 0;
  try {
    while (stack.length > 0) {
      const current = stack.pop()!;
      const item = current.value;
      if (current.leave) { ancestors.delete(item as object); continue; }
      if (++visited > maxValues || current.depth > maxDepth) return false;
      if (item === null || typeof item === "boolean") continue;
      if (typeof item === "number") { if (!Number.isFinite(item)) return false; continue; }
      if (typeof item === "string") {
        textUnits += item.length;
        if (textUnits > maxTextUnits) return false;
        continue;
      }
      if (typeof item !== "object" || ancestors.has(item)) return false;
      const array = Array.isArray(item);
      if (array && (item as unknown[]).length > maxValues) return false;
      const prototype: unknown = Object.getPrototypeOf(item);
      if (!array && prototype !== Object.prototype && prototype !== null) return false;
      if (array && prototype !== Array.prototype) return false;
      if (Reflect.ownKeys(item).length > maxValues - visited) return false;
      const descriptors = Object.getOwnPropertyDescriptors(item);
      if (Object.getOwnPropertySymbols(item).length > 0) return false;
      const entries = Object.entries(descriptors).filter(([key, descriptor]) => array ? key !== "length" : descriptor.enumerable);
      if (visited + entries.length > maxValues) return false;
      ancestors.add(item);
      stack.push({ value: item, depth: current.depth, leave: true });
      if (array && (item as unknown[]).length !== entries.length) return false;
      for (const [key, descriptor] of entries) {
        if (!("value" in descriptor)) return false;
        textUnits += key.length;
        if (textUnits > maxTextUnits) return false;
        stack.push({ value: descriptor.value, depth: current.depth + 1 });
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Deep-clones a JSON-safe value via serialize/deserialize. */
export function cloneJsonValue<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
