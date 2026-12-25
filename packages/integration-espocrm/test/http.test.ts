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

  const account = (overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({ id: "acc001", name: "A", type: "Customer", industry: "", website: "", description: "", versionNumber: 7, ...overrides }), { status: 200 });
  const update = { accountId: "acc001", expectedVersionNumber: 7, expectedType: "Customer", newType: "Partner", mode: "update" } as const;
  const provider = (fetchImpl: typeof fetch, requestTimeoutMs?: number) => createEspoCrmHttpProvider({ baseUrl: "https://espocrm.test", apiKey: "secret-test-key", allowedAccountIds: ["acc001"], fetchImpl, ...(requestTimeoutMs ? { requestTimeoutMs } : {}) });

  it("guards the write with the version header EspoCRM enforces, not an ignored body field", async () => {
    let put: RequestInit | undefined;
    await provider(async (_url, init) => {
      if (init?.method === "PUT") { put = init; return account({ type: "Partner", versionNumber: 8 }); }
      return account(put ? { type: "Partner", versionNumber: 8 } : {});
    }).applyQualification(update, {});
    expect(new Headers(put?.headers).get("x-version-number")).toBe("7");
    expect(JSON.parse(String(put?.body))).toEqual({ type: "Partner" });
  });

  it.each([
    [429, "rate_limited"],
    [400, "rejected"],
    [409, "precondition_failed"],
    [500, "outcome_unknown"],
    [503, "outcome_unknown"],
    [408, "outcome_unknown"],
  ])("maps a PUT answered with HTTP %i to %s, with one write attempt", async (status, reason) => {
    let puts = 0;
    const result = await provider(async (_url, init) => {
      if (init?.method !== "PUT") return account();
      puts += 1;
      return new Response("", { status });
    }).applyQualification(update, {});
    expect(result).toEqual({ status: "failed", reason });
    expect(puts).toBe(1);
  });

  it("treats a failed read before the write as unavailable, never as an unknown outcome", async () => {
    let puts = 0;
    const result = await provider(async (_url, init) => {
      if (init?.method === "PUT") puts += 1;
      throw new Error("connection refused");
    }).applyQualification(update, {});
    expect(result).toEqual({ status: "failed", reason: "unavailable" });
    expect(puts).toBe(0);
  });

  it("treats an unreadable answer to an accepted write as unknown", async () => {
    const result = await provider(async (_url, init) => (init?.method === "PUT" ? new Response("<html>", { status: 200 }) : account())).applyQualification(update, {});
    expect(result).toEqual({ status: "failed", reason: "outcome_unknown" });
  });

  it("bounds every request: a write that never answers is unknown", async () => {
    const result = await provider((_url, init) => (init?.method === "PUT"
      ? new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))
      : Promise.resolve(account())), 20).applyQualification(update, {});
    expect(result).toEqual({ status: "failed", reason: "outcome_unknown" });
  });
});
