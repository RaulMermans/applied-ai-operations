import { useEffect, useState } from "react";
import { api, type StudioOverview } from "../api";
import { StatusBadge } from "../status";

export function OverviewPage() {
  const [data, setData] = useState<StudioOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.overview().then(setData).catch((err: Error) => setError(err.message));
  }, []);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="loading">Loading overview…</div>;
  return (
    <>
      <div className="grid-metrics">
        {data.metrics.map((metric) => (
          <div className="metric" key={metric.id}>
            <div className="label">{metric.label}</div>
            <div className="value">{metric.value === null ? "Unavailable" : metric.value}</div>
            <div className="scope">{metric.unavailableReason ?? metric.scope}</div>
          </div>
        ))}
      </div>
      {data.emptyGuidance ? <div className="panel"><div className="empty">{data.emptyGuidance}</div></div> : null}
      <div className="panel">
        <h2>Recent executions</h2>
        <table className="data">
          <thead><tr><th>Run</th><th>Status</th><th>Workflow</th><th>Started</th></tr></thead>
          <tbody>
            {data.recentRuns.length === 0 ? <tr><td colSpan={4} className="empty">No persisted Runs in the current source.</td></tr> : data.recentRuns.map((run) => (
              <tr className="clickable" key={run.runId} onClick={() => { window.location.hash = `#/runs/${run.runId}`; }}>
                <td className="mono">{run.runId}</td>
                <td><StatusBadge value={run.status} /></td>
                <td className="mono">{run.workflowId}@{run.workflowVersion}</td>
                <td className="mono">{run.startedAt ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>Data sources</h2>
        <table className="data">
          <thead><tr><th>Source</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>
            {data.project.inspectionSources.map((source) => (
              <tr key={source.sourceId}>
                <td>{source.sourceId}</td>
                <td><StatusBadge value={source.status} /></td>
                <td>{source.diagnostic ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
