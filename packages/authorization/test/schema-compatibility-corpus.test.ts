import { describe, expect, it } from "vitest";
import { AuthorizationContextSchema, AuthorizationRequestSchema } from "../src/types.js";

const context = {
  schemaVersion: 1,
  principal: { id: "user.alice", type: "user" },
  grantedPermissionClasses: ["read_only", "write_draft"],
};

const request = {
  schemaVersion: 1,
  action: "tool.execute",
  resource: { type: "tool", id: "local.lookup", version: "1.0.0" },
  requiredPermissionClasses: ["read_only"],
  context,
};

describe("Authorization context corpus", () => {
  it("accepts attested authority envelopes and rejects bypass fields", () => {
    expect(AuthorizationContextSchema.safeParse(context).success).toBe(true);
    expect(AuthorizationRequestSchema.safeParse(request).success).toBe(true);
    expect(AuthorizationContextSchema.safeParse({ ...context, admin: true }).success).toBe(false);
    expect(AuthorizationContextSchema.safeParse({ ...context, allowAll: true }).success).toBe(false);
    expect(AuthorizationContextSchema.safeParse({ ...context, grantedPermissionClasses: ["read_only", "read_only"] }).success).toBe(false);
  });
});
