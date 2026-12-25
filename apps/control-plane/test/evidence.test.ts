import { describe, expect, it } from "vitest";
import type { DurableCheckpoint } from "@aao/durability";
import { beforeAfter, subjectProblem } from "../src/studio/evidence.js";

const proposal = { schemaVersion: 1 as const, kind: "governed_external_action" as const, toolRef: { id: "crm.update", version: "1.0.0" }, operation: "crm.update", target: { system: "crm", resourceType: "account", resourceId: "a1" }, arguments: { newType: "Partner", expectedType: "Lead" }, providerIdempotency: "none" as const };
const checkpoint = (value: unknown) => ({ executionSnapshot: { stateSnapshot: { values: { proposal: value } } } }) as unknown as DurableCheckpoint;

describe("a proposal that Studio cannot show", () => {
  it("names the wrong fields and never their values", () => {
    const problem = subjectProblem(checkpoint({ ...proposal, target: { ...proposal.target, resourceId: "secret name" } }), "proposal");
    expect(problem).toContain("target.resourceId");
    expect(problem).not.toContain("secret");
  });
  it("says so if there is none", () => {
    expect(subjectProblem(undefined, "proposal")).toMatch(/cannot be retrieved/);
    expect(subjectProblem(checkpoint(proposal), "other")).toMatch(/cannot be retrieved/);
  });
});

describe("the short comparison", () => {
  it("uses the declared old value, and otherwise shows the whole proposal without a guess", () => {
    expect(beforeAfter(proposal, [{ path: "arguments.newType", type: "choice", current: "Lead", proposed: "Partner" }])).toEqual({ before: "Lead", after: "Partner" });
    expect(beforeAfter(proposal, [{ path: "arguments.newType", type: "choice", proposed: "Partner" }])).toEqual({ before: null, after: proposal.arguments });
  });
});
