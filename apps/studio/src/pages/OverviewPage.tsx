import { useEffect, useState } from "react";
import { api, type StudioOverview } from "../api";
import { ExecutionBadge, describeExecution } from "../Execution";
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
      {!data.project.operations.enabled ? <div className="banner">{data.project.operations.reason}</div> : (
        <div className="banner">Operational host is enabled for {data.project.operations.requester?.id ?? "requester"} / {data.project.operations.reviewer?.id ?? "reviewer"}.</div>
      )}
      {data.pendingApprovals.length > 0 ? (
        <div className="panel">
          <h2>Pending approvals</h2>
          <table className="data">
            <thead><tr><th>Change</th><th>Requester</th><th>Status</th></tr></thead>
            <tbody>
              {data.pendingApprovals.map((item) => (
                <tr className="clickable" key={item.approvalId} onClick={() => { window.location.hash = `#/approvals/${item.approvalId}`; }}>
                  <td>{item.proposalSummary ?? `${item.nodeId} · ${(item.permissionClasses ?? []).join(", ") || "approval"}`}</td>
                  <td className="mono">{item.requestedBy.id}</td>
                  <td><StatusBadge value={item.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data.execution && data.execution.length > 0 ? (
        <div className="panel">
          <h2>Worker queue</h2>
          <table className="data">
            <thead><tr><th>Run</th><th>State</th><th>Detail</th></tr></thead>
            <tbody>
              {data.execution.map((job) => (
                <tr className={job.state === "parked" ? "clickable warn-row" : "clickable"} key={job.runId} onClick={() => { window.location.hash = `#/runs/${job.runId}`; }}>
                  <td className="mono">{job.runId}</td>
                  <td><ExecutionBadge job={job} /></td>
                  <td>{describeExecution(job)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data.unresolvedExternalActions.length > 0 ? (
        <div className="panel">
          <h2>Unresolved external actions</h2>
          <table className="data">
            <thead><tr><th>Run</th><th>Operation</th><th>Resource</th><th>Outcome</th></tr></thead>
            <tbody>
              {data.unresolvedExternalActions.map((item) => (
                <tr className="clickable warn-row" key={`${item.runId}-${item.operation}-${item.resourceId}`} onClick={() => { window.location.hash = `#/runs/${item.runId}`; }}>
                  <td className="mono">{item.runId}</td>
                  <td className="mono">{item.operation}</td>
                  <td className="mono">{item.resourceId}</td>
                  <td>{item.outcomeStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="panel">
        <h2>Recent executions</h2>
        <table className="data">
          <thead><tr><th>Run</th><th>Status</th><th>Workflow</th><th>Started</th></tr></thead>
          <tbody>
            {data.recentRuns.length === 0 ? <tr><td colSpan={4} className="empty">No persisted Runs in the current source.</td></tr> : data.recentRuns.map((run) => (
              <tr className="clickable" key={run.runId} onClick={() => { window.location.hash = `#/runs/${run.runId}`; }}>
                <td className="mono">{run.runId}</td>
                <td><StatusBadge value={run.status} /></td>
                <td>{run.workflowId}</td>
                <td className="mono">{run.startedAt ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
