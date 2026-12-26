import { durabilityCodeOf, type DurableBackend, type DurableJob, type JobSettlement } from "@aao/durability";

export type JobBackend = Pick<DurableBackend, "tenantId" | "queue" | "runLeased">;

export interface JobRunnerOptions {
  /** One per tenant. The worker claims from them in turn, so a tenant with many jobs cannot hold back the others. */
  readonly backends: readonly JobBackend[];
  readonly execute: (job: DurableJob, tenantId: string) => Promise<JobSettlement>;
  readonly workerId: string;
  readonly concurrency: number;
  readonly pollMs: number;
  readonly leaseMs: number;
  readonly heartbeatMs: number;
  /** The database belongs to another version of AAO. This process can store nothing any more and must end. */
  readonly onWrongStoreVersion?: () => void;
  readonly log: (event: string, extra?: Record<string, unknown>) => void;
}

const MAX_CLAIM_BACKOFF_MS = 10_000;

/**
 * Claims jobs and keeps their leases alive (ADR-051). It decides nothing
 * about a Run. If this process stalls or loses its lease, the database
 * refuses its writes. The runner only notices and stops caring.
 */
export function createJobRunner(options: JobRunnerOptions) {
  const { backends, workerId, log } = options;
  const active = new Map<string, { job: DurableJob; backend: JobBackend; finished: Promise<void> }>();
  let stopping = false;
  let turn = 0;
  let claimFailures = 0;
  let lastPollAt = Date.now();
  let wake: () => void = () => undefined;
  let loop: Promise<void> | undefined;

  const pause = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => { clearTimeout(timer); resolve(); };
  });

  async function runJob(backend: JobBackend, job: DurableJob): Promise<void> {
    const facts = { tenant_id: backend.tenantId, job_id: job.jobId, run_id: job.runId, kind: job.payload.kind, attempt: job.attempt, lease_epoch: job.leaseEpoch };
    const lease = { jobId: job.jobId, workerId, leaseEpoch: job.leaseEpoch };
    log(job.reclaimedFromWorkerId ? "job_reclaimed" : "job_claimed", { ...facts, ...(job.reclaimedFromWorkerId ? { reclaimed_from: job.reclaimedFromWorkerId } : {}) });
    let beating = false;
    const heartbeat = setInterval(() => {
      if (beating) return;
      beating = true;
      backend.queue.heartbeat(lease, options.leaseMs)
        .then((held) => { if (!held) { clearInterval(heartbeat); log("lease_lost", facts); } }, () => log("heartbeat_failed", facts))
        .finally(() => { beating = false; });
    }, options.heartbeatMs);
    try {
      const settlement = await backend.runLeased(job, () => options.execute(job, backend.tenantId));
      log("job_settled", { ...facts, state: settlement.state, ...("code" in settlement ? { code: settlement.code } : {}), ...(settlement.state === "retry" ? { delay_ms: settlement.delayMs } : {}) });
    } catch (error) {
      // Not settled. The lease runs out, and a worker continues from the stored state.
      log("job_abandoned", { ...facts, code: durabilityCodeOf(error) });
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function claimNext(): Promise<{ backend: JobBackend; job: DurableJob } | undefined> {
    for (let offset = 0; offset < backends.length; offset += 1) {
      const index = (turn + offset) % backends.length;
      const backend = backends[index]!;
      const job = await backend.queue.claim({ workerId, leaseMs: options.leaseMs });
      if (job) { turn = (index + 1) % backends.length; return { backend, job }; }
    }
    return undefined;
  }

  async function claimAll(): Promise<void> {
    while (!stopping && active.size < options.concurrency) {
      const claimed = await claimNext();
      if (!claimed) return;
      const { backend, job } = claimed;
      const finished = runJob(backend, job).finally(() => { active.delete(job.jobId); wake(); });
      active.set(job.jobId, { job, backend, finished });
    }
  }

  return {
    start(): void {
      loop ??= (async () => {
        while (!stopping) {
          try {
            await claimAll();
            claimFailures = 0;
            lastPollAt = Date.now();
          } catch (error) {
            claimFailures += 1;
            log("claim_failed", { code: durabilityCodeOf(error), failures: claimFailures });
            if (durabilityCodeOf(error) === "DURABILITY_STORE_VERSION") { stopping = true; options.onWrongStoreVersion?.(); }
          }
          if (!stopping) await pause(Math.min(MAX_CLAIM_BACKOFF_MS, options.pollMs * 2 ** Math.min(claimFailures, 10)));
        }
      })();
    },
    /**
     * Stops claiming, lets running jobs finish, and gives the rest back after
     * `timeoutMs`. A job given back can be claimed at once. This process can
     * no longer write to it.
     */
    async stop(timeoutMs: number): Promise<{ released: number }> {
      stopping = true;
      wake();
      // A claim that is already on its way may still add a job.
      await loop;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all([...active.values()].map((entry) => entry.finished)),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
      ]);
      clearTimeout(timer);
      let released = 0;
      for (const { job, backend } of [...active.values()]) {
        try {
          if (await backend.queue.release({ jobId: job.jobId, workerId, leaseEpoch: job.leaseEpoch })) released += 1;
        } catch (error) {
          log("release_failed", { job_id: job.jobId, code: durabilityCodeOf(error) });
        }
      }
      return { released };
    },
    status: () => ({ stopping, active: active.size, claimFailures, lastPollAt }),
  };
}
export type JobRunner = ReturnType<typeof createJobRunner>;
