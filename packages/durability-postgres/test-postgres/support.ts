import { randomBytes } from "node:crypto";
import { afterAll, afterEach, inject } from "vitest";
import type { DurableBackend, DurableJob, DurableJobPayload, JobSettlement } from "@aao/durability";
import { createPool, createPostgresBackend } from "../src/index.js";

export const databaseUrl = inject("databaseUrl");
export const sql = createPool({ connectionString: databaseUrl, poolSize: 4 });
const open = new Set<DurableBackend>();
afterEach(async () => { await Promise.all([...open].map((backend) => backend.close().catch(() => undefined))); open.clear(); });
afterAll(() => sql.end());

export const newProject = () => `project.${randomBytes(6).toString("hex")}`;
/** One "process": its own pool and its own memory. */
export function backendFor(projectId: string): DurableBackend {
  const backend = createPostgresBackend({ connectionString: databaseUrl, projectId, poolSize: 6 });
  open.add(backend);
  return backend;
}

export const WORKFLOW = { workflowId: "durable.approval", workflowVersion: "1.0.0" };
export const enqueue = (backend: DurableBackend, runId: string, payload: DurableJobPayload = { kind: "start", values: {} }) =>
  backend.transact({ runId }, (transaction) => transaction.enqueue({ runId, ...WORKFLOW, payload }));
export const claim = async (backend: DurableBackend, workerId = "worker.a", leaseMs = 30_000): Promise<DurableJob> => {
  const job = await backend.queue.claim({ workerId, leaseMs });
  if (!job) throw new Error("no job to claim");
  return job;
};
export const DONE: JobSettlement = { state: "done" };
/** Runs `work` as the leased owner of a Run, the way a worker does. */
export async function leased<T>(backend: DurableBackend, runId: string, work: () => Promise<T>, payload: DurableJobPayload = { kind: "start", values: {} }): Promise<T> {
  await enqueue(backend, runId, payload);
  const job = await claim(backend);
  let result!: T;
  await backend.runLeased(job, async () => { result = await work(); return DONE; });
  return result;
}
export const expireLeases = (projectId: string) => sql.query("UPDATE aao.jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE project_id = $1 AND state = 'leased'", [projectId]);
export async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try { await work; return undefined; } catch (error) { return (error as { code?: string }).code ?? String(error); }
}
