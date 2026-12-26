import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import Fastify from "fastify";
import { DurabilityError } from "@aao/durability";
import { createPool } from "@aao/durability-postgres";
import { registerStudioApi } from "../src/studio/routes.js";
import type { StudioSessionRecord } from "../src/studio/session.js";
import { createProjectStudioAggregation, type StudioHostContext } from "../src/studio/project-source.js";
import { startHosted, tokenOf, until, Browser, type Hosted } from "./hosted.js";

/** Attacks 2 and 3 of ADR-052: approving one's own Run, and using a link that belongs to someone else. */
let hosted: Hosted;
let alice: Browser; // requester and reviewer
let bob: Browser; // reviewer
let carol: Browser; // reviewer
beforeAll(async () => {
  hosted = await startHosted();
  hosted.person("alice", "acme", "requester", "reviewer");
  hosted.person("bob", "acme", "reviewer");
  hosted.person("carol", "acme", "reviewer");
  [alice, bob, carol] = [await hosted.signIn("alice"), await hosted.signIn("bob"), await hosted.signIn("carol")];
  await hosted.startWorker("worker.one");
  await hosted.startWorker("worker.two");
});
afterAll(() => hosted?.stop());

const preview = (browser: Browser, token: string) => browser.send("POST", "/api/v1/remote/preview", { token });
const decide = (browser: Browser, token: string, reason?: string) => browser.send("POST", "/api/v1/remote/decision", { token, ...(reason ? { reason } : {}) });
const pending = async (approvalId: string) => (await hosted.approval("acme", approvalId)).status === "pending";

describe("2. approving one's own Run", () => {
  it("is refused everywhere for the requester, then a colleague approves and a worker resumes once", async () => {
    const runId = await hosted.start(alice);
    const { approvalId, expectedFingerprint } = await hosted.waiting("acme", runId);
    // Studio's button calls the same route as a direct request.
    const own = [
      await alice.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint }),
      await alice.act(`/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint, reason: "mine", changes: [{ path: "arguments.type", value: "Customer" }] }),
    ];
    expect(own.map((reply) => reply.status)).toEqual([403, 403]);
    const { links, requestedBy, callback, tenant } = await hosted.link("acme", runId, bob.id);
    expect({ requestedBy, callback, tenant: tenant?.id }).toEqual({ requestedBy: alice.id, callback: undefined, tenant: "acme" });
    for (const attempt of [await preview(alice, tokenOf(links.approve)), await decide(alice, tokenOf(links.approve))]) expect(attempt.status).toBe(403);
    // No link was ever made for the requester, although Alice is a reviewer too.
    await hosted.link("acme", runId, carol.id);
    expect(hosted.messages("acme").filter((item) => item.runId === runId).map((item) => item.reviewerId).sort()).toEqual([bob.id, carol.id].sort());
    expect(await pending(approvalId)).toBe(true);
    expect(hosted.crm.acme.state.puts).toBe(0);

    expect((await decide(bob, tokenOf(links.approve))).body.status).toBe("approved");
    await hosted.reaches("acme", runId, "COMPLETED");
    expect(hosted.crm.acme.state).toMatchObject({ puts: 1, applied: 1 });
    const { events, valid } = await hosted.backend("acme").readAudit([runId]);
    expect(valid).toBe(true);
    const resumed = events.filter((event) => event.type === "run.resumed");
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({ actor: { type: "service" }, payload: { requesterId: alice.id, approvedBy: { id: bob.id, type: "user" }, approvalChannel: "remote-link" } });
    expect(resumed[0]!.actor?.id).toMatch(/^worker:worker\.(one|two)$/);
    expect(events.find((event) => event.type === "approval.resolved")).toMatchObject({ actor: { id: bob.id } });
    expect((await hosted.backend("acme").store.getRun(runId))?.requester?.id).toBe(alice.id);
    // Carol's own link lost the race.
    expect((await decide(carol, tokenOf((await hosted.link("acme", runId, carol.id)).links.approve))).status).toBe(409);
  });
});

describe("3. a link in the wrong hands", () => {
  it("does nothing without sign-in or for another reviewer, and still works for its owner", async () => {
    const runId = await hosted.start(alice, "acc002");
    const { approvalId } = await hosted.waiting("acme", runId);
    const { links } = await hosted.link("acme", runId, bob.id);
    const token = tokenOf(links.approve);
    const thief = new Browser(hosted.origin);
    hosted.person("eve", "globex", "reviewer");
    const eve = await hosted.signIn("eve");
    const attempts = [
      [thief, 401, "AUTH_REQUIRED"], [carol, 403, "REMOTE_APPROVAL_FORBIDDEN"], [alice, 403, "REMOTE_APPROVAL_FORBIDDEN"], [eve, 403, "REMOTE_APPROVAL_FORBIDDEN"],
    ] as const;
    for (const [browser, status, code] of attempts) {
      for (const reply of [await preview(browser, token), await decide(browser, token)]) {
        expect({ status: reply.status, code: reply.body.error.code }).toEqual({ status, code });
        expect(reply.text).not.toContain("Northwind");
      }
    }
    expect((await decide(bob, `${token.slice(0, -2)}xx`)).status).toBe(401);
    expect(await pending(approvalId)).toBe(true);

    // The page sends a signed-out reviewer through the provider and back.
    hosted.idp.state.current = "bob";
    const back = await thief.get(await thief.leave("/approve"));
    expect([back.status, back.headers.get("location")]).toEqual([302, "/approve"]);
    expect((await preview(thief, token)).body).toMatchObject({ action: "approve", reviewerId: bob.id, requestedBy: alice.id });
    expect((await decide(thief, token)).status).toBe(200);
    expect((await decide(bob, token)).status).toBe(409);
    await hosted.reaches("acme", runId, "COMPLETED");
  });

  it("stops at once for a reviewer whom an admin disabled", async () => {
    hosted.person("root", "acme", "admin");
    hosted.person("dave", "acme", "reviewer");
    const [root, dave] = [await hosted.signIn("root"), await hosted.signIn("dave")];
    const runId = await hosted.start(alice, "acc003");
    const { approvalId } = await hosted.waiting("acme", runId);
    const { links } = await hosted.link("acme", runId, dave.id);
    expect((await root.act(`/admin/members/${dave.id}/status`, { status: "disabled" })).status).toBe(200);
    expect((await decide(dave, tokenOf(links.approve))).status).toBe(401);
    await expect(hosted.signIn("dave")).rejects.toThrow("403");
    expect(await pending(approvalId)).toBe(true);
  });

  it("parks a Run whose requester was disabled before the write", async () => {
    hosted.person("fred", "acme", "requester");
    const [root, fred] = [await hosted.signIn("root"), await hosted.signIn("fred")];
    const runId = await hosted.start(fred, "acc004");
    const { approvalId, expectedFingerprint } = await hosted.waiting("acme", runId);
    const before = hosted.crm.acme.state.puts;
    await root.act(`/admin/members/${fred.id}/status`, { status: "disabled" });
    expect((await bob.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint })).status).toBe(200);
    await until("the job to be parked", async () => (await hosted.backend("acme").queue.latest([runId])).get(runId)?.lastErrorCode === "REQUESTER_NOT_ACTIVE");
    expect(hosted.crm.acme.state.puts).toBe(before);
  });
});

describe("sending the links", () => {
  it("does not make one tenant wait for the slow webhook of another", async () => {
    hosted.person("gina", "globex", "requester");
    hosted.person("eve", "globex", "reviewer");
    await hosted.signIn("eve");
    const gina = await hosted.signIn("gina");
    const hook = hosted.hook.globex.state;
    const before = hook.received.length;
    hook.delayMs = 30_000; // AAO gives up after five seconds for each message.
    const slow = [];
    for (const account of ["acc005", "acc006", "acc007", "acc008"]) slow.push(await hosted.start(gina, account));
    await Promise.all(slow.map((runId) => hosted.waiting("globex", runId)));
    await until("globex to be busy", () => hook.received.length > before);
    await hosted.link("acme", await hosted.start(alice, "acc005"), bob.id);
    expect(hook.received.length - before).toBeLessThan(slow.length);
    hook.delayMs = 0;
  }, 60_000);

  it("reads only the Runs that wait, however many there were before", async () => {
    const { runId, approvalId } = hosted.messages("acme").at(-1)!;
    const read = new Set<string>();
    let listed = 0;
    const backend = hosted.backend("acme");
    const studio = createProjectStudioAggregation(hosted.root, undefined, { ...backend, snapshot: async (scope) => {
      const store = await backend.snapshot(scope);
      return { ...store, listRunIds: () => { listed += 1; return store.listRunIds(); }, getLatestCheckpoint: (id: string) => { read.add(id); return store.getLatestCheckpoint(id); } };
    } }, hosted.env);
    const all = (await studio.approvals()).filter((item) => item.status === "pending");
    expect(listed).toBe(1);
    const everyRun = read.size;
    read.clear();
    expect(await studio.approvals({ pendingOnly: true })).toEqual(all);
    expect(all.map((item) => item.runId)).toContain(runId);
    expect([...read].sort()).toEqual(all.map((item) => item.runId).sort());
    expect(read.size).toBeLessThan(everyRun);
    read.clear();
    expect(await studio.approval(approvalId)).toMatchObject({ runId, status: "pending", resolutionEnabled: true, proposalSummary: all.find((item) => item.runId === runId)!.proposalSummary });
    expect([...read]).toEqual([runId]);
    expect(listed).toBe(1);
  });

  it("still sends, decides, and continues when a tenant has more Approvals than one list may hold", async () => {
    const owner = createPool({ connectionString: inject("databaseUrl"), poolSize: 1 });
    try {
      const old = hosted.messages("acme")[0]!; // Decided long ago. 10,001 copies of it stand for years of use.
      await owner.query("CREATE TEMP TABLE ids AS SELECT 'old.' || n AS id FROM generate_series(1, 10001) n");
      const key = [hosted.projectId, old.runId];
      await owner.query("INSERT INTO aao.runs SELECT (jsonb_populate_record(r, jsonb_build_object('run_id', ids.id))).* FROM aao.runs r, ids WHERE r.tenant_id = 'acme' AND r.project_id = $1 AND r.run_id = $2", key);
      await owner.query("INSERT INTO aao.approvals SELECT (jsonb_populate_record(a, jsonb_build_object('run_id', ids.id, 'approval_id', ids.id))).* FROM aao.approvals a, ids WHERE a.tenant_id = 'acme' AND a.project_id = $1 AND a.run_id = $2 AND a.status <> 'pending'", key);
    } finally { await owner.end(); }
    await expect(hosted.backend("acme").snapshot()).rejects.toMatchObject({ code: "DURABILITY_CORRUPT_STATE" });
    const byLink = await hosted.start(alice, "acc006");
    expect((await decide(bob, tokenOf((await hosted.link("acme", byLink, bob.id)).links.approve))).body.status).toBe("approved");
    const inStudio = await hosted.start(alice, "acc007");
    const { approvalId } = await hosted.link("acme", inStudio, bob.id);
    const shown = await bob.studio(`/approvals/${approvalId}`);
    expect((await bob.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint: (shown.body.approval as { requestFingerprint: string }).requestFingerprint })).status).toBe(200);
    for (const runId of [byLink, inStudio]) {
      await hosted.reaches("acme", runId, "COMPLETED");
      expect((await alice.studio(`/runs/${runId}`)).status).toBe(200);
    }
  }, 60_000);
});

describe("a database that is away for a moment", () => {
  it("is reported as unavailable, not as an empty list or as invalid evidence", async () => {
    const backend = hosted.backend("acme");
    const { runId, approvalId } = hosted.messages("acme").at(-1)!;
    const away = () => Promise.reject(new DurabilityError("DURABILITY_IO_FAILED"));
    const studioWith = (changed: Partial<typeof backend>) => createProjectStudioAggregation(hosted.root, undefined, { ...backend, ...changed }, hosted.env);
    const never = studioWith({ snapshot: away });
    for (const read of [never.approvals(), never.approval(approvalId), never.runs({}), never.run(runId), never.audit({ runId })]) await expect(read).rejects.toMatchObject({ code: "DURABILITY_IO_FAILED" });
    expect((await never.overview()).metrics[0]).toMatchObject({ value: null, unavailableReason: "Durability store unavailable" });

    const app = Fastify();
    registerStudioApi(app, { boundHost: "hosted-oidc", authenticate: async () => ({ host: { studio: never } as unknown as StudioHostContext, session: {} as StudioSessionRecord }) });
    const answer = await app.inject(`/api/v1/studio/approvals/${approvalId}`);
    expect([answer.statusCode, answer.json().error.code]).toEqual([503, "STUDIO_STORE_UNAVAILABLE"]);
    await app.close();
  });
});
