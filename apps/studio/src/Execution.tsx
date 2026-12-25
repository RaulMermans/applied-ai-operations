import type { StudioExecution } from "./api";
import { StatusBadge } from "./status";

export const isActive = (job: StudioExecution | null | undefined): boolean => job != null && ["queued", "leased", "lease_expired"].includes(job.state);

const WORK: Record<StudioExecution["kind"], string> = { start: "start", resume: "resume", retry: "retry" };

/** One plain sentence about who works on the Run, or why nobody does. */
export function describeExecution(job: StudioExecution): string {
  const worker = job.workerId ?? "A worker";
  switch (job.state) {
    case "queued":
      if (job.lastErrorCode) return `Retry ${job.retryCount} is scheduled for ${job.availableAt}. Last error: ${job.lastErrorCode}. No new approval is needed.`;
      return `Queued for ${WORK[job.kind]}. A worker takes it when one is free.`;
    case "leased":
      return `${worker} is working on it (attempt ${job.attempt}).${job.reclaimedFromWorkerId ? ` It took over from ${job.reclaimedFromWorkerId}, which stopped answering.` : ""}`;
    case "lease_expired":
      return `${worker} stopped answering. Another worker takes over from the last saved step.`;
    case "parked":
      return `Parked after ${job.retryCount} ${job.retryCount === 1 ? "retry" : "retries"}: ${job.lastErrorCode ?? "unknown error"}. No worker continues it. The approved payload is kept. Check the cause, then use the action on this page.`;
    case "done":
      return `Last job finished on ${worker}.${job.reclaimedFromWorkerId ? ` It had taken over from ${job.reclaimedFromWorkerId}.` : ""}`;
  }
}

const LABEL: Record<StudioExecution["state"], string> = { queued: "queued", leased: "running", lease_expired: "reclaiming", parked: "parked", done: "done" };

export function ExecutionBadge({ job }: { job: StudioExecution }) {
  return <StatusBadge value={job.state === "queued" ? `queued_for_${WORK[job.kind]}` : LABEL[job.state]} />;
}

export function ExecutionBanner({ job }: { job: StudioExecution }) {
  return (
    <div className={job.state === "parked" || job.state === "lease_expired" ? "banner warn" : "banner"} role="status">
      <ExecutionBadge job={job} /> {describeExecution(job)}
    </div>
  );
}
