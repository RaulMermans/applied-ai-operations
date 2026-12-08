import { useEffect, useState } from "react";
import { api, type StudioRun } from "../api";
import { StatusBadge } from "../status";

export function RunsPage() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [runs, setRuns] = useState<StudioRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (workflowId) params.set("workflowId", workflowId);
    const query = params.toString() ? `?${params}` : "";
    api.runs(query).then((body) => setRuns(body.runs)).catch((err: Error) => setError(err.message));
  }, [search, status, workflowId]);

  if (error) return <div className="error">{error}</div>;
  return (
    <>
      <div className="filters">
        <input className="input" placeholder="Search run id" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search run identifier" />
        <select className="select" value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {["COMPLETED", "FAILED", "CANCELLED", "WAITING", "WAITING_FOR_APPROVAL", "RUNNING", "UNKNOWN"].map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <input className="input" placeholder="Workflow id" value={workflowId} onChange={(event) => setWorkflowId(event.target.value)} aria-label="Filter by workflow" />
      </div>
      <div className="panel">
        <h2>Persisted runs</h2>
        {!runs ? <div className="loading">Loading runs…</div> : (
          <table className="data">
            <thead><tr><th>Run</th><th>Status</th><th>Source</th><th>Workflow</th><th>Updated</th></tr></thead>
            <tbody>
              {runs.length === 0 ? <tr><td colSpan={5} className="empty">No Runs match the current filters.</td></tr> : runs.map((run) => (
                <tr className="clickable" key={run.runId} onClick={() => { window.location.hash = `#/runs/${run.runId}`; }}>
                  <td className="mono">{run.runId}</td>
                  <td><StatusBadge value={run.status} /></td>
                  <td className="mono" title={run.statusReason ?? run.statusSource}>{run.statusSource.replaceAll("_", " ").toLowerCase()}</td>
                  <td className="mono">{run.workflowId}@{run.workflowVersion}</td>
                  <td className="mono">{run.finishedAt ?? run.startedAt ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
