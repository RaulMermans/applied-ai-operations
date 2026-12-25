import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHosted, type Browser, type Hosted, type TenantName } from "./hosted.js";

/** Attacks 1 and 6 of ADR-052: reaching into another tenant over HTTP, and tenants that share workers. */
let hosted: Hosted;
let alice: Browser; // acme, requester
let mallory: Browser; // globex, every role
beforeAll(async () => {
  hosted = await startHosted();
  hosted.person("alice", "acme", "requester");
  hosted.person("mallory", "globex", "viewer", "requester", "reviewer", "admin");
  [alice, mallory] = [await hosted.signIn("alice"), await hosted.signIn("mallory")];
});
afterAll(() => hosted?.stop());

describe("1. another tenant's identifiers", () => {
  it("answer 404 for every read and every action, also with claimed headers, while both tenants share the pool", async () => {
    const worker = await hosted.startWorker("worker.one");
    const runId = await hosted.start(alice);
    const { approvalId, expectedFingerprint } = await hosted.waiting("acme", runId);
    await worker.kill();
    const own = await alice.studio(`/runs/${runId}/workspace`);
    expect(own.text).toContain("Northwind Labs");
    const secrets = [runId, approvalId, "Northwind", expectedFingerprint, alice.id];

    const claimed = { "x-tenant-id": "acme", "x-actor-id": alice.id, "x-role": "admin", "x-forwarded-host": "acme.example" };
    const attacks = [
      ...[`/runs/${runId}`, `/runs/${runId}/workspace`, `/approvals/${approvalId}`].flatMap((path) => [() => mallory.studio(path), () => mallory.studio(path, claimed)]),
      ...[`/runs/${runId}/resume`, `/runs/${runId}/retry-external`, `/runs/${runId}/cancel`, `/approvals/${approvalId}/request-remote`].map((path) => () => mallory.act(path, {}, claimed)),
      () => mallory.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint }),
      () => mallory.act(`/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint, reason: "x", changes: [{ path: "arguments.type", value: "Customer" }] }),
    ];
    const lists = ["/runs", "/approvals", "/overview", "/audit", `/audit?runId=${runId}`];
    // Many requests of both tenants take turns on the same pooled connections.
    await Promise.all(Array.from({ length: 8 }, async () => {
      const [refused, listed, mine] = await Promise.all([
        Promise.all(attacks.map((attack) => attack())), Promise.all(lists.map((path) => mallory.studio(path, claimed))), Promise.all(lists.map((path) => alice.studio(path))),
      ]);
      expect(refused.map((reply) => reply.status)).toEqual(attacks.map(() => 404));
      expect(listed.map((reply) => reply.status)).toEqual(lists.map(() => 200));
      expect(mine.every((reply) => reply.text.includes(runId))).toBe(true);
      for (const reply of [...refused, ...listed]) for (const secret of secrets) expect(reply.text.replaceAll(`Unknown run '${runId}'`, "")).not.toContain(secret);
    }));

    expect((await hosted.approval("acme", approvalId)).status).toBe("pending");
    expect(await hosted.backend("globex").store.listRunIds()).toEqual([]);
    expect((await hosted.backend("globex").queue.latest()).size).toBe(0);
    const audit = await hosted.backend("acme").readAudit([runId]);
    expect(audit.valid).toBe(true);
    expect(JSON.stringify(audit.events)).not.toContain(mallory.id);
  });

  it("a tenant's own settings decide what Studio shows, and no value is shown", async () => {
    const [settings, integrations] = [await alice.studio("/settings"), await alice.studio("/integrations")];
    expect(settings.body.project).toMatchObject({ executionMode: "live", durabilityBackend: "postgres" });
    expect(`${settings.text}${integrations.text}`).not.toMatch(/key-of-|hook-secret|SECRETPATH|A declared environment key is missing/);
  });

  it("a session cookie cannot be moved to another tenant", async () => {
    const [name, value] = [...mallory.cookies][0]!;
    const [, id, signature] = value.split(".");
    for (const forged of [`acme.${id}.${signature}`, `acme.${id}.`, `acme.${id}`, `default.${id}.${signature}`]) {
      expect((await mallory.studio("/runs", { cookie: `${name}=${forged}` })).status).toBe(401);
    }
  });
});

describe("6. two tenants on shared workers", () => {
  it("runs jobs of both at once, each with its own CRM key, workspace, evidence, and requester", async () => {
    hosted.person("bob", "acme", "reviewer");
    hosted.person("gina", "globex", "requester");
    const [bob, gina] = [await hosted.signIn("bob"), await hosted.signIn("gina")];
    for (const id of Object.keys(hosted.crm.globex.state.others)) hosted.crm.globex.state.others[id]!.name = "Globex Secret";
    for (const id of Object.keys(hosted.crm.acme.state.others)) hosted.crm.acme.state.others[id]!.name = "Acme Secret";
    await Promise.all([hosted.startWorker("worker.x"), hosted.startWorker("worker.y")]);
    const accounts = Array.from({ length: 6 }, (_, index) => `acc00${index + 2}`);
    const side = async (tenant: TenantName, requester: Browser, reviewer: Browser, secret: string, foreign: string) => Promise.all(accounts.map(async (account) => {
      const runId = await hosted.start(requester, account);
      const { approvalId, expectedFingerprint } = await hosted.waiting(tenant, runId);
      const workspace = await requester.studio(`/runs/${runId}/workspace`);
      expect(workspace.text).toContain(secret);
      expect(workspace.text).not.toContain(foreign);
      expect((await reviewer.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint })).status).toBe(200);
      await hosted.reaches(tenant, runId, "COMPLETED");
      return runId;
    }));
    const [acme, globex] = await Promise.all([side("acme", alice, bob, "Acme Secret", "Globex Secret"), side("globex", gina, mallory, "Globex Secret", "Acme Secret")]);

    for (const [tenant, runs, requester, other] of [["acme", acme, alice, globex], ["globex", globex, gina, acme]] as const) {
      expect(hosted.crm[tenant].state).toMatchObject({ applied: 6, puts: 6, refused: 0 });
      const { store } = hosted.backend(tenant);
      for (const runId of runs) {
        expect((await store.getRun(runId))?.requester).toEqual({ id: requester.id, type: "user" });
        const { events, valid } = await hosted.backend(tenant).readAudit([runId]);
        expect(valid).toBe(true);
        expect(events.length).toBeGreaterThan(0);
      }
      for (const runId of other) expect(await store.getRun(runId)).toBeUndefined();
    }
  });
});
