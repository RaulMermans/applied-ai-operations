import { durabilityCodeOf, type DurableBackend, type DurableJob, type JobSettlement } from "@aao/durability";

export interface JobRunnerOptions {
  readonly backend: Pick<DurableBackend, "queue" | "runLeased">;
  readonly execute: (job: DurableJob) => Promise<JobSettlement>;
  readonly workerId: string;
  readonly concurrency: number;
  readonly pollMs: number;
  readonly leaseMs: number;
  readonly heartbeatMs: number;
  readonly log: (event: string, extra?: Record<string, unknown>) => void;
}

const MAX_CLAIM_BACKOFF_MS = 10_000;

/**
 * Claims jobs and keeps their leases alive (ADR-051). It decides nothing
 * about a Run. If this process stalls or loses its lease, the database
 * refuses its writes. The runner only notices and stops caring.
 */
export function createJobRunner(options: JobRunnerOptions) {
  const { backend, workerId, log } = options;
  const active = new Map<string, { job: DurableJob; finished: Promise<void> }>();
  let stopping = false;
  let claimFailures = 0;
  let lastPollAt = Date.now();
  let wake: () => void = () => undefined;
  let loop: Promise<void> | undefined;

  const pause = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => { clearTimeout(timer); resolve(); };
  });

  async function runJob(job: DurableJob): Promise<void> {
    const facts = { job_id: job.jobId, run_id: job.runId, kind: job.payload.kind, attempt: job.attempt, lease_epoch: job.leaseEpoch };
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
      const settlement = await backend.runLeased(job, () => options.execute(job));
      log("job_settled", { ...facts, state: settlement.state, ...("code" in settlement ? { code: settlement.code } : {}), ...(settlement.state === "retry" ? { delay_ms: settlement.delayMs } : {}) });
    } catch (error) {
      // Not settled. The lease runs out, and a worker continues from the stored state.
      log("job_abandoned", { ...facts, code: durabilityCodeOf(error) });
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function claimAll(): Promise<void> {
    while (!stopping && active.size < options.concurrency) {
      const job = await backend.queue.claim({ workerId, leaseMs: options.leaseMs });
      if (!job) return;
      const finished = runJob(job).finally(() => { active.delete(job.jobId); wake(); });
      active.set(job.jobId, { job, finished });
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
      for (const { job } of [...active.values()]) {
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
