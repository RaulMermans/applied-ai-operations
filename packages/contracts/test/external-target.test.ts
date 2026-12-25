import { describe, expect, it } from "vitest";
import { ExternalTargetSchema } from "../src/index.js";

const valid = (resourceId: string, over: object = {}) => ExternalTargetSchema.safeParse({ system: "github", resourceType: "issue", resourceId, ...over }).success;

describe("the resource ID of an external target (ADR-054)", () => {
  it.each(["acme:widgets:7", "acme/.github#7", "_private-", "a--b", "x".repeat(256)])("allows %s", (id) => { expect(valid(id)).toBe(true); });
  it.each(["", "a b", "a\nb", "é", "x".repeat(257), "a\u202eb"])("refuses %j", (id) => { expect(valid(id)).toBe(false); });
  it("keeps AAO's own identifiers narrow", () => {
    expect([valid("a", { system: "_x" }), valid("a", { resourceType: "a/b" })]).toEqual([false, false]);
  });
});
