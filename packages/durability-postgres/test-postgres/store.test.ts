import { describe, expect, it } from "vitest";
import type { ApprovalRecord } from "@aao/contracts";
import { createFileDurabilityStore, listDurableApprovals, type DurabilityStore, type DurableCheckpoint, type DurableOperation } from "@aao/durability";
import { bob, clockAt, createEffects, initial, tempRoot, world } from "../../durability/test/fixtures.js";
import { backendFor, codeOf, databaseUrl, enqueue, leased, newProject, sql } from "./support.js";

/** The same checks run against the file store and against Postgres, so the two cannot drift apart. */
const STORES = {
  file: () => ({ store: createFileDurabilityStore({ root: tempRoot() }), as: <T>(_runId: string, work: () => Promise<T>) => work() }),
  postgres: () => {
    const backend = backendFor(newProject());
    return { store: backend.store, as: <T>(runId: string, work: () => Promise<T>) => leased(backend, runId, work, { kind: "resume", trigger: "manual" }) };
  },
};
const at = (checkpoint: DurableCheckpoint, sequence: number): DurableCheckpoint => ({ ...checkpoint, sequence, checkpointId: `checkpoint.${String(sequence).padStart(6, "0")}` });
const waitingRun = async (store: DurabilityStore, runId: string) => {
  const w = world({ root: "unused", effects: createEffects(), clock: clockAt(0), store });
  const result = await w.host.execute({ runId, initialState: initial(runId) });
  if (!result.ok) throw new Error(JSON.stringify(result.failure));
  return w;
};

describe.each(Object.entries(STORES))("DurabilityStore rules: %s", (_name, open) => {
  it("stores a Run with an unbroken chain and refuses to create it again", async () => {
    const { store, as } = open();
    await as("run.a", async () => {
      await waitingRun(store, "run.a");
      const latest = (await store.getLatestCheckpoint("run.a"))!;
      expect(latest.sequence).toBe(2);
      expect(latest.executionSnapshot.run.status).toBe("WAITING_FOR_APPROVAL");
      expect(await codeOf(store.createRun((await store.getRun("run.a"))!, at(latest, 0)))).toBe("DURABLE_RUN_ALREADY_EXISTS");
      expect(await store.getLatestCheckpoint("run.a")).toEqual(latest);
    });
    expect(await store.listRunIds()).toEqual(["run.a"]);
    expect(await store.getRun("run.none")).toBeUndefined();
    expect(await codeOf(store.getOperationsForRun("run.none"))).toBe("DURABLE_RUN_NOT_FOUND");
    expect(await codeOf(store.getCancellation("run.none"))).toBe("DURABLE_RUN_NOT_FOUND");
    expect(await codeOf(store.getRun("../escape"))).toBe("DURABILITY_INVALID_INPUT");
  });

  it("accepts only the next checkpoint, and only once", async () => {
    const { store, as } = open();
    await as("run.a", async () => {
      await waitingRun(store, "run.a");
      const latest = (await store.getLatestCheckpoint("run.a"))!;
      for (const sequence of [2, 4]) expect(await codeOf(store.writeCheckpoint(at(latest, sequence)))).toBe("DURABILITY_CONFLICT");
      const race = await Promise.allSettled([store.writeCheckpoint(at(latest, 3)), store.writeCheckpoint(at(latest, 3))]);
      expect(race.map((item) => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    });
  });

  it("keeps the operation ledger: one intent, one outcome, one replay", async () => {
    const { store, as } = open();
    await as("run.a", async () => {
      await waitingRun(store, "run.a");
      const operation: DurableOperation = { schemaVersion: 1, operationId: "op.s9.a1", runId: "run.a", nodeId: "draft", kind: "tool", step: 9, stateRevision: 1, attempt: 1, maxAttempts: 1, recoveryReplayCount: 0, status: "STARTED", startedAt: "2026-10-08T12:00:00.000Z" };
      await store.beginOperation(operation);
      expect(await codeOf(store.beginOperation(operation))).toBe("DURABILITY_CONFLICT");
      await store.markOperationReplay("run.a", "op.s9.a1", 0);
      expect(await codeOf(store.markOperationReplay("run.a", "op.s9.a1", 0))).toBe("DURABILITY_CONFLICT");
      expect(await codeOf(store.markOperationReplay("run.a", "op.s9.a1", 1))).toBe("DURABILITY_CONFLICT");
      expect(await codeOf(store.recordOperationOutcome("run.a", "op.s9.a1", { kind: "nonsense" } as never, operation.startedAt))).toBe("DURABILITY_INVALID_INPUT");
      const outcome = { kind: "success", statePatch: { x: 1 } } as const;
      await store.recordOperationOutcome("run.a", "op.s9.a1", outcome, "2026-10-08T12:00:01.000Z");
      expect(await codeOf(store.recordOperationOutcome("run.a", "op.s9.a1", outcome, "2026-10-08T12:00:02.000Z"))).toBe("DURABILITY_CONFLICT");
      expect((await store.getOperationsForRun("run.a")).at(-1)).toMatchObject({ operationId: "op.s9.a1", status: "OUTCOME_RECORDED", recoveryReplayCount: 1 });
    });
  });

  it("keeps the first cancellation and its requester", async () => {
    const { store, as } = open();
    await as("run.a", async () => {
      await waitingRun(store, "run.a");
      const first = await store.requestCancellation("run.a", "2026-10-08T12:00:00.000Z", { requestedBy: bob, reasonCode: "OPERATOR_REQUEST" });
      expect(await store.requestCancellation("run.a", "2026-10-08T13:00:00.000Z", { requestedBy: { id: "user.alice", type: "user" } })).toEqual(first);
    });
  });

  it("resolves an Approval once and never changes what was asked", async () => {
    const { store, as } = open();
    await as("run.a", async () => {
      const w = await waitingRun(store, "run.a");
      const [pending] = store.approvals.list!() as [ApprovalRecord];
      expect(store.approvals.create({ ...pending, requestedAt: "2020-01-01T00:00:00.000Z" })).toEqual(pending);
      const approved = w.approvals.approve(pending.approvalId, bob);
      expect(store.approvals.compareAndSetResolution(pending.approvalId, { ...approved, status: "rejected" })).toBe(false);
      expect(store.approvals.get(pending.approvalId)).toEqual(approved);
      const result = await w.host.resume("run.a");
      expect(result.execution?.run.status).toBe("COMPLETED");
    });
  });
});

describe("Postgres store: what a database adds", () => {
  it("refuses execution writes without a lease, also inside a decision", async () => {
    const backend = backendFor(newProject());
    await leased(backend, "run.a", async () => { await waitingRun(backend.store, "run.a"); });
    const next = at((await backend.store.getLatestCheckpoint("run.a"))!, 3);
    expect(await codeOf(backend.store.writeCheckpoint(next))).toBe("DURABILITY_INVALID_INPUT");
    expect(await codeOf(backend.transact({ runId: "run.a" }, () => backend.store.writeCheckpoint(next)))).toBe("DURABILITY_LEASE_LOST");
    expect(await codeOf(backend.transact({ runId: "run.a" }, () => backend.store.assertLease!("run.a")))).toBe("DURABILITY_LEASE_LOST");
    expect((await backend.store.getLatestCheckpoint("run.a"))!.sequence).toBe(2);
    expect(() => backend.store.approvals.list!()).toThrow();
    const snapshot = await backend.snapshot();
    expect(listDurableApprovals(snapshot)).toHaveLength(1);
    expect(() => snapshot.approvals.create({} as never)).toThrow();
  });

  it("fails closed on stored data that was changed or removed, and Postgres refuses to change evidence", async () => {
    const projectId = newProject();
    const backend = backendFor(projectId);
    await leased(backend, "run.a", async () => { await waitingRun(backend.store, "run.a"); });
    for (const table of ["checkpoints", "audit_events", "trace_events"]) {
      await enqueue(backend, `run.${table}`);
      await sql.query(`INSERT INTO aao.${table} ${table === "checkpoints" ? "(tenant_id, project_id, run_id, sequence, checkpoint) VALUES ('default', $1, 'run.a', 3, '{}')" : `(tenant_id, project_id, ${table === "audit_events" ? "stream_id" : "run_id"}, sequence, event_id, event) VALUES ('default', $1, 'x', 0, 'e', '{}')`}`, [projectId]);
      await expect(sql.query(`UPDATE aao.${table} SET sequence = 9 WHERE project_id = $1`, [projectId])).rejects.toThrow("append-only");
      await expect(sql.query(`DELETE FROM aao.${table} WHERE project_id = $1`, [projectId])).rejects.toThrow("append-only");
    }
    expect(await codeOf(backend.store.getLatestCheckpoint("run.a"))).toBe("DURABILITY_CORRUPT_STATE");
    await sql.query("UPDATE aao.approvals SET status = 'approved' WHERE project_id = $1", [projectId]);
    expect(await codeOf(backend.snapshot())).toBe("DURABILITY_CORRUPT_STATE");
  });

  it("keeps projects apart in one database and leaks no driver text", async () => {
    const [one, two] = [backendFor(newProject()), backendFor(newProject())];
    await leased(one, "run.same", async () => { await waitingRun(one.store, "run.same"); });
    expect(await two.store.listRunIds()).toEqual([]);
    await leased(two, "run.same", async () => { await waitingRun(two.store, "run.same"); });
    await one.close();
    const error = await one.store.getRun("run.same").catch((caught: Error) => caught) as Error;
    expect((error as { code?: string }).code).toBe("DURABILITY_IO_FAILED");
    expect(`${error.message}${error.stack}`).not.toContain(new URL(databaseUrl).pathname.slice(1));
  });
});
