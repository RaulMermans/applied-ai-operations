import type { JsonValue } from "@aao/contracts";

/**
 * A deliberately strict JSON-safety check, used to validate executor output
 * at the Runtime boundary. `JSON.stringify`-based cloning is not enough here
 * on its own: `Object.entries`/`Object.values` on a `Date`, a `Map`, or a
 * class instance without any own enumerable properties can *look* like an
 * empty plain object to a naive structural check, silently hiding the fact
 * that untrusted executor output was not actually plain JSON. This function
 * instead checks each object's prototype explicitly, so a `Date`, a `Map`, a
 * `Set`, or any class instance is rejected regardless of its own properties.
 */
export function isJsonSafe(value: unknown): value is JsonValue {
  // The same check precedes JSON cloning and many canonical schema parses.
  // Bound traversal before either operation can allocate an unbounded result.
  const MAX_DEPTH = 64;
  const MAX_VALUES = 100_000;
  const MAX_TEXT_UNITS = 16_000_000;
  const stack: Array<{ value: unknown; depth: number; leave?: boolean }> = [{ value, depth: 0 }];
  const ancestors = new Set<object>();
  let visited = 0;
  let textUnits = 0;
  try {
    while (stack.length > 0) {
      const current = stack.pop()!;
      const item = current.value;
      if (current.leave) { ancestors.delete(item as object); continue; }
      if (++visited > MAX_VALUES || current.depth > MAX_DEPTH) return false;
      if (item === null || typeof item === "boolean") continue;
      if (typeof item === "number") { if (!Number.isFinite(item)) return false; continue; }
      if (typeof item === "string") {
        textUnits += item.length;
        if (textUnits > MAX_TEXT_UNITS) return false;
        continue;
      }
      if (typeof item !== "object" || ancestors.has(item)) return false;
      const array = Array.isArray(item);
      if (array && (item as unknown[]).length > MAX_VALUES) return false;
      const prototype: unknown = Object.getPrototypeOf(item);
      if (!array && prototype !== Object.prototype && prototype !== null) return false;
      if (array && prototype !== Array.prototype) return false;
      if (Reflect.ownKeys(item).length > MAX_VALUES - visited) return false;
      const descriptors = Object.getOwnPropertyDescriptors(item);
      if (Object.getOwnPropertySymbols(item).length > 0) return false;
      const entries = Object.entries(descriptors).filter(([key, descriptor]) => array ? key !== "length" : descriptor.enumerable);
      if (visited + entries.length > MAX_VALUES) return false;
      ancestors.add(item);
      stack.push({ value: item, depth: current.depth, leave: true });
      if (array && (item as unknown[]).length !== entries.length) return false;
      for (const [key, descriptor] of entries) {
        if (!("value" in descriptor)) return false; // do not invoke getters
        textUnits += key.length;
        if (textUnits > MAX_TEXT_UNITS) return false;
        stack.push({ value: descriptor.value, depth: current.depth + 1 });
      }
    }
    return true;
  } catch {
    // Proxies and hostile property traps are unsupported JSON inputs.
    return false;
  }
}

/** Deep-clones a JSON-safe value via serialize/deserialize, the smallest reliable approach without an immutable-data library. */
export function cloneJsonValue<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
