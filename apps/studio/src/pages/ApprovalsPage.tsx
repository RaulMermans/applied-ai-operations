import { useEffect, useState } from "react";
import { api, type StudioApproval } from "../api";
import { StatusBadge } from "../status";

export function ApprovalsPage() {
  const [rows, setRows] = useState<StudioApproval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.approvals().then((body) => setRows(body.approvals)).catch((err: Error) => setError(err.message));
  }, []);
  if (error) return <div className="error">{error}</div>;
  if (!rows) return <div className="loading">Loading approvals…</div>;
  return (
    <div className="panel">
      <h2>Approval inbox (read-only)</h2>
      <table className="data">
        <thead><tr><th>Approval</th><th>Status</th><th>Run</th><th>Proposal</th><th>Roles</th><th>Reviewer</th><th>Fingerprint</th></tr></thead>
        <tbody>
          {rows.length === 0 ? <tr><td colSpan={7} className="empty">No Approval records in this project.</td></tr> : rows.map((row) => (
            <tr className="clickable" key={row.approvalId} onClick={() => { window.location.hash = `#/runs/${row.runId}`; }}>
              <td className="mono">{row.approvalId}</td>
              <td><StatusBadge value={row.status} /></td>
              <td className="mono">{row.runId}</td>
              <td>{row.proposalSummary ?? "—"}</td>
              <td className="mono">{row.requiredApproverRoleIds.join(", ")}</td>
              <td className="mono">{row.resolvedBy?.id ?? "Pending"}</td>
              <td className="mono" title={row.requestFingerprint}>{row.requestFingerprint.slice(0, 12)}…</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
