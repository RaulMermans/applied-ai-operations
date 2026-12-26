import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startWebhookDouble } from "../../../examples/account-qualification/test/doubles.js";
import type { RemoteDelivery } from "../src/remote/ledger.js";
import { createRemoteApprovals } from "../src/remote/service.js";
import type { StudioOperationRuntime } from "../src/studio/operations.js";
import type { StudioAggregation } from "../src/studio/project-source.js";

/** Found by `pnpm test:soak`: one request that could not be sent held back every request after it, and a reviewer waited forever. */
describe("sending waiting requests", () => {
  let hook: Awaited<ReturnType<typeof startWebhookDouble>>;
  beforeAll(async () => { hook = await startWebhookDouble(); });
  afterAll(() => hook.close());

  it("goes on when one of them was decided meanwhile, or cannot be read", async () => {
    const row = (name: string) => ({ approvalId: `approval.${name}`, runId: `run.${name}`, status: "pending", requestedBy: { id: "alice", type: "user" } });
    const rows = ["decided", "broken", "waiting"].map(row);
    const deliveries: RemoteDelivery[] = [];
    const studio = {
      approvals: async () => rows,
      approval: async (id: string) => {
        if (id === "approval.broken") throw new Error("the store refused");
        const item = rows.find((candidate) => candidate.approvalId === id)!;
        return { ...item, status: id === "approval.decided" ? "approved" : "pending", resolutionEnabled: true, requestFingerprint: "a".repeat(64), subject: { operation: "account.update", target: { system: "crm", resourceType: "account", resourceId: "1" }, arguments: {} } };
      },
      project: async () => ({ projectId: "project", name: "Project" }),
    } as unknown as StudioAggregation;
    const operations = { capability: { enabled: true }, backend: { remote: {
      readDeliveries: async (id: string) => deliveries.filter((item) => item.approvalId === id),
      recordDelivery: async (delivery: RemoteDelivery) => { deliveries.push(delivery); },
    } } } as unknown as StudioOperationRuntime;
    const remote = createRemoteApprovals({
      config: { tokenSecret: "t".repeat(32), webhookSecret: "w".repeat(32), publicOrigin: "http://127.0.0.1:1", port: 1, ttlMinutes: 5, webhookUrl: hook.url, format: "webhook" },
      operations, studio, studioUrl: "http://127.0.0.1:1/studio", tenant: { id: "acme", name: "Acme", reviewersFor: async () => ["bob"] },
    });
    await remote.sendWaiting();
    await remote.sendWaiting();
    expect(hook.state.received.map((item) => (JSON.parse(item.body) as { approvalId: string }).approvalId)).toEqual(["approval.waiting"]);
    expect(deliveries).toMatchObject([{ approvalId: "approval.waiting", reviewerId: "bob", status: "sent" }]);
  });
});
