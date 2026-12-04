import { describe, expect, it } from "vitest";
import { createEspoCrmHttpProvider } from "../src/http.js";

describe("EspoCRM HTTP provider", () => {
  it("refuses accounts outside the synthetic dataset", async () => {
    const provider = createEspoCrmHttpProvider({
      baseUrl: "https://espocrm.test",
      apiKey: "secret-test-key",
      allowedAccountIds: ["acc001"],
      fetchImpl: async () => { throw new Error("network should not run"); },
    });
    const result = await provider.getAccount("other", {});
    expect(result).toEqual({ status: "failed", reason: "forbidden_dataset" });
  });

  it("maps HTTP 409 to precondition failure and does not invent success", async () => {
    const provider = createEspoCrmHttpProvider({
      baseUrl: "https://espocrm.test",
      apiKey: "secret-test-key",
      allowedAccountIds: ["acc001"],
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/Account/acc001") && !url.includes("select=")) {
          return new Response("", { status: 409 });
        }
        return new Response(JSON.stringify({ id: "acc001", name: "A", type: "Customer", industry: "", website: "", description: "", versionNumber: 1 }), { status: 200 });
      },
    });
    const result = await provider.applyQualification({
      accountId: "acc001",
      expectedVersionNumber: 1,
      expectedType: "Customer",
      newType: "Partner",
      mode: "update",
    }, {});
    expect(result).toEqual({ status: "failed", reason: "precondition_failed" });
  });

  it("treats a PUT transport failure as unknown rather than confirmed", async () => {
    let puts = 0;
    const provider = createEspoCrmHttpProvider({
      baseUrl: "https://espocrm.test",
      apiKey: "secret-test-key",
      allowedAccountIds: ["acc001"],
      fetchImpl: async (input, init) => {
        if (init?.method === "PUT") {
          puts += 1;
          throw new Error("reset");
        }
        return new Response(JSON.stringify({ id: "acc001", name: "A", type: "Customer", industry: "", website: "", description: "", versionNumber: 1 }), { status: 200 });
      },
    });
    const result = await provider.applyQualification({
      accountId: "acc001",
      expectedVersionNumber: 1,
      expectedType: "Customer",
      newType: "Partner",
      mode: "update",
    }, {});
    expect(puts).toBe(1);
    expect(result).toEqual({ status: "failed", reason: "outcome_unknown" });
  });
});
