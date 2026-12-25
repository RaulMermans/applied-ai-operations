import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTO, Browser, startHosted, type Hosted, type Reply } from "./hosted.js";

/** Attack 5 of ADR-052: doing more than a role or a key allows. */
let hosted: Hosted;
let people: Record<"victor" | "alice" | "bob" | "root", Browser>;
let run: { runId: string; approvalId: string; expectedFingerprint: string };
beforeAll(async () => {
  hosted = await startHosted();
  hosted.person("victor", "acme", "viewer");
  hosted.person("alice", "acme", "requester");
  hosted.person("bob", "acme", "reviewer");
  hosted.person("root", "acme", "admin", "reviewer");
  people = { victor: await hosted.signIn("victor"), alice: await hosted.signIn("alice"), bob: await hosted.signIn("bob"), root: await hosted.signIn("root") };
  await hosted.startWorker("worker.one");
  const runId = await hosted.start(people.alice);
  run = { runId, ...await hosted.waiting("acme", runId) };
});
afterAll(() => hosted?.stop());

const createKey = async (body: object = { name: "nightly" }) => (await people.root.act("/admin/api-keys", body)).body as { key: string; apiKey: { keyId: string; prefix: string } };
const program = (key: string | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> =>
  new Browser(hosted.origin).send(method, path, body, { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers });
const input = { workflowId: AUTO, input: { accountId: "acc002" } };

describe("5. roles", () => {
  it("each role does exactly its own work", async () => {
    const { runId, approvalId, expectedFingerprint } = run;
    const start = (browser: Browser) => browser.act(`/workflows/${AUTO}/runs`, { input: { accountId: "acc009" } });
    const decide = (browser: Browser) => browser.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint });
    const { victor, alice, bob, root } = people;
    for (const browser of Object.values(people)) expect((await browser.studio(`/runs/${runId}`)).status).toBe(200);
    for (const browser of [victor, bob, root]) for (const reply of [await start(browser), await browser.act(`/runs/${runId}/cancel`), await browser.act(`/runs/${runId}/resume`)]) expect(reply.status).toBe(403);
    for (const browser of [victor, alice]) expect((await decide(browser)).status).toBe(403);
    for (const browser of [victor, alice, bob]) for (const reply of [await browser.studio("/admin/members"), await browser.act("/admin/api-keys", { name: "x" }), await browser.act(`/admin/members/${root.id}/status`, { status: "disabled" })]) expect(reply.status).toBe(403);
    expect((await hosted.approval("acme", approvalId)).status).toBe("pending");
  });

  it("a requester controls only their own Runs, and the server chooses the Run ID", async () => {
    hosted.person("rita", "acme", "requester");
    const rita = await hosted.signIn("rita");
    for (const action of ["resume", "retry-external", "cancel"]) expect((await rita.act(`/runs/${run.runId}/${action}`)).status).toBe(403);
    expect((await rita.act(`/approvals/${run.approvalId}/request-remote`)).status).toBe(403);
    expect((await rita.act(`/workflows/${AUTO}/runs`, { runId: "run.chosen", input: { accountId: "acc009" } })).status).toBe(409);
    expect((await rita.act("/evaluations/runtime-foundation/run")).status).toBe(403);
  });

  it("refuses a mutation without the CSRF token, from another origin, or for another host", async () => {
    const path = `/workflows/${AUTO}/runs`;
    const body = { input: { accountId: "acc009" } };
    const before = (await hosted.backend("acme").queue.latest()).size;
    for (const headers of <Record<string, string>[]>[{ "x-aao-studio-csrf": "" }, { "x-aao-studio-csrf": people.bob.csrf }, { origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }]) expect((await people.alice.act(path, body, headers)).status).toBe(403);
    expect((await hosted.backend("acme").queue.latest()).size).toBe(before);
    expect((await fetch(`${hosted.origin.replace("127.0.0.1", "localhost")}/api/v1/studio/session`)).status).toBe(403);
    expect((await new Browser(hosted.origin).get("/api/v1/inspection/runs")).status).toBe(404);
  });

  it("applies a role that the provider took away at the next sign-in, also to older sessions", async () => {
    hosted.person("nina", "acme", "requester", "reviewer");
    const older = await hosted.signIn("nina");
    expect((await older.studio("/session")).body.capabilities.resolveApprovals).toBe(true);
    hosted.person("nina", "acme", "viewer");
    await hosted.signIn("nina");
    expect((await older.act(`/approvals/${run.approvalId}/resolve`, { decision: "approved", expectedFingerprint: run.expectedFingerprint })).status).toBe(403);
  });
});

describe("5. API keys", () => {
  it("starts a Run as itself, once per Idempotency-Key, and reads only that Run", async () => {
    const { key, apiKey } = await createKey();
    const other = await createKey({ name: "other" });
    const once = { "idempotency-key": "order-1" };
    const replies = await Promise.all(Array.from({ length: 4 }, () => program(key, "POST", "/api/v1/runs", input, once)));
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 200, 200, 202]);
    const runId = replies[0]!.body.runId as string;
    expect(new Set(replies.map((reply) => reply.body.runId)).size).toBe(1);
    expect((await program(key, "POST", "/api/v1/runs", { ...input, input: { accountId: "acc003" } }, once)).status).toBe(409);
    expect((await program(key, "GET", `/api/v1/runs/${runId}`)).body).toMatchObject({ runId, requesterId: `apikey.${apiKey.keyId}` });
    for (const reply of [await program(other.key, "GET", `/api/v1/runs/${runId}`), await program(key, "GET", `/api/v1/runs/${run.runId}`), await program(key, "GET", "/api/v1/runs/none")]) expect(reply.status).toBe(404);

    const { approvalId, expectedFingerprint } = await hosted.waiting("acme", runId);
    // The admin who made the key is a reviewer too, but asked for this Run through the key.
    expect((await people.root.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint })).status).toBe(403);
    expect((await people.bob.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint })).status).toBe(200);
    await hosted.reaches("acme", runId, "COMPLETED");
    expect((await program(key, "GET", `/api/v1/runs/${runId}`)).body.status).toBe("COMPLETED");
    const { events } = await hosted.backend("acme").readAudit([runId]);
    expect(events.find((event) => event.type === "run.resumed")?.payload).toMatchObject({ requesterId: `apikey.${apiKey.keyId}`, approvedBy: { id: people.bob.id } });
    expect(hosted.messages("acme").filter((item) => item.runId === runId).map((item) => item.reviewerId)).not.toContain(people.root.id);
  });

  it("cannot claim another identity, and cannot approve anything", async () => {
    const { key } = await createKey();
    const claims = [{ requesterId: people.alice.id }, { requestedBy: { id: people.alice.id, type: "user" } }, { tenantId: "globex" }, { roles: ["reviewer"] }];
    for (const claim of claims) expect((await program(key, "POST", "/api/v1/runs", { ...input, ...claim })).status).toBe(403);
    const started = await program(key, "POST", "/api/v1/runs", input, { "x-actor-id": people.alice.id, "x-tenant-id": "globex" });
    expect(started.body.requesterId).toMatch(/^apikey\./);
    expect(await hosted.backend("globex").queue.latest()).toEqual(new Map());

    const { approvalId, expectedFingerprint } = run;
    for (const [method, path, body] of [
      ["POST", `/api/v1/studio/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint }],
      ["POST", `/api/v1/studio/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint, reason: "x", changes: [{ path: "arguments.type", value: "Customer" }] }],
      ["GET", "/api/v1/studio/runs", undefined], ["GET", "/api/v1/studio/admin/api-keys", undefined],
      ["POST", "/api/v1/remote/decision", { token: "x" }], ["POST", "/api/v1/studio/admin/api-keys", { name: "more" }],
    ] as const) expect((await program(key, method, path, body)).status).toBe(401);
    expect((await hosted.approval("acme", approvalId)).status).toBe("pending");
  });

  it("refuses a revoked, an expired, a changed, and a foreign key", async () => {
    const [revoked, expired] = [await createKey(), await createKey()];
    expect((await people.root.act(`/admin/api-keys/${revoked.apiKey.keyId}/revoke`)).status).toBe(200);
    const { sql } = await import("../../../packages/durability-postgres/test-postgres/support.js");
    await sql.query("UPDATE aao.api_keys SET expires_at = clock_timestamp() - interval '1 second' WHERE project_id = $1 AND key_id = $2", [hosted.projectId, expired.apiKey.keyId]);
    const { key } = await createKey();
    const last = key.at(-1) === "A" ? "B" : "A";
    for (const value of [undefined, "", "x", revoked.key, expired.key, `${key.slice(0, -2)}${last}${last}`, key.replace("aaok.acme.", "aaok.globex."), key.replace("aaok.acme.", "aaok.default."), `${key}.x`]) {
      expect((await program(value, "POST", "/api/v1/runs", input)).status).toBe(401);
      expect((await program(value, "GET", `/api/v1/runs/${run.runId}`)).status).toBe(401);
    }
    // A browser session is not a key either.
    expect((await people.alice.send("POST", "/api/v1/runs", input)).status).toBe(401);
  });

  it("keeps no secret: not in the database, not in a list, not in the log", async () => {
    const { key, apiKey } = await createKey();
    const secret = key.split(".")[3]!;
    const listed = await people.root.studio("/admin/api-keys");
    expect(listed.text).toContain(apiKey.prefix);
    const { sql } = await import("../../../packages/durability-postgres/test-postgres/support.js");
    const { rows } = await sql.query("SELECT row_to_json(k)::text AS stored FROM aao.api_keys k WHERE project_id = $1", [hosted.projectId]);
    for (const place of [listed.text, JSON.stringify(rows), hosted.server.output]) expect(place).not.toContain(secret);
  });
});
