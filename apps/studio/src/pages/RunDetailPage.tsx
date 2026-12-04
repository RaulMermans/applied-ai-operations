import { useEffect, useState } from "react";
import { api, type StudioRunDetail } from "../api";
import { StatusBadge } from "../status";

export function RunDetailPage({ runId }: { runId: string }) {
  const [detail, setDetail] = useState<StudioRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.run(runId).then(setDetail).catch((err: Error) => setError(err.message));
  }, [runId]);
  if (error) return <div className="error">{error}</div>;
  if (!detail) return <div className="loading">Loading run…</div>;
  const run = detail.summary;
  const durable = detail.durable;
  return (
    <>
      <p><a href="#/runs">← Runs</a></p>
      <div className="panel">
        <h2>Authoritative lifecycle</h2>
        <table className="kv">
          <tbody>
            <tr><th>Run</th><td className="mono">{run.runId}</td></tr>
            <tr><th>Status</th><td><StatusBadge value={run.status} /></td></tr>
            <tr><th>Status source</th><td className="mono">{run.statusSource}</td></tr>
            <tr><th>Evidence</th><td>{detail.evidenceKind.replaceAll("_", " ")}</td></tr>
            <tr><th>Workflow</th><td className="mono">{run.workflowId}@{run.workflowVersion}</td></tr>
            <tr><th>Requester</th><td className="mono">{durable?.requester?.id ?? "—"}</td></tr>
            <tr><th>Checkpoint</th><td className="mono">{durable ? `${durable.checkpoint.sequence} · ${durable.checkpoint.checkpointId}` : "—"}</td></tr>
            <tr><th>Approval wait</th><td className="mono">{durable?.wait?.approvalId ?? "—"}</td></tr>
            <tr><th>Failure</th><td>{durable?.failure ? `${durable.failure.code}: ${durable.failure.message}` : "—"}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>External actions</h2>
        {!durable?.externalActions?.length ? <div className="empty">No journaled external actions.</div> : (
          <table className="data">
            <thead><tr><th>Operation</th><th>Target</th><th>Outcome</th><th>Recovery</th></tr></thead>
            <tbody>
              {durable.externalActions.map((action) => (
                <tr key={action.toolExecutionId}>
                  <td className="mono">{action.operation}</td>
                  <td className="mono">{action.target.resourceId}</td>
                  <td><StatusBadge value={action.outcome?.status ?? "unavailable"} /></td>
                  <td>{action.recoveryStatus ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
