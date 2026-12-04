import { useEffect, useState } from "react";
import { api, type StudioApproval, type StudioApprovalDetail } from "../api";
import { StatusBadge } from "../status";

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function ApprovalsPage({
  selectedId,
  canReview,
}: {
  selectedId?: string;
  canReview: boolean;
}) {
  const [rows, setRows] = useState<StudioApproval[] | null>(null);
  const [detail, setDetail] = useState<StudioApprovalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.approvals().then((body) => setRows(body.approvals)).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    api.approval(selectedId).then((body) => setDetail(body.approval)).catch((err: Error) => setError(err.message));
  }, [selectedId]);

  const resolve = async (decision: "approved" | "rejected") => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const confirmed = await api.resolveApproval(detail.approvalId, decision, detail.requestFingerprint);
      setResult(`${confirmed.status} by ${confirmed.resolvedBy?.id ?? "reviewer"}`);
      setDetail((await api.approval(detail.approvalId)).approval);
      setRows((await api.approvals()).approvals);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resolution failed");
    } finally {
      setBusy(false);
    }
  };

  if (error && !rows) return <div className="error">{error}</div>;
  if (!rows) return <div className="loading">Loading approvals…</div>;
  return (
    <div className="split">
      <div className="panel">
        <h2>Inbox</h2>
        <table className="data">
          <thead><tr><th>Status</th><th>Requester</th><th>Run</th><th>Proposal</th></tr></thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={4} className="empty">No Approval records in this project.</td></tr> : rows.map((row) => (
              <tr className="clickable" key={row.approvalId} onClick={() => { window.location.hash = `#/approvals/${row.approvalId}`; }}>
                <td><StatusBadge value={row.status} /></td>
                <td className="mono">{row.requestedBy.id}</td>
                <td className="mono">{row.runId}</td>
                <td>{row.proposalSummary ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>Review</h2>
        {!detail ? <div className="empty">Select a pending Approval. The browser never supplies reviewer authority.</div> : (
          <>
            <table className="kv">
              <tbody>
                <tr><th>Approval</th><td className="mono">{detail.approvalId}</td></tr>
                <tr><th>Requester</th><td className="mono">{detail.requestedBy.id}</td></tr>
                <tr><th>Run</th><td><a href={`#/runs/${detail.runId}`}>{detail.runId}</a></td></tr>
                <tr><th>Workflow</th><td className="mono">{detail.associatedWorkflowId ?? "—"}</td></tr>
                <tr><th>Roles</th><td className="mono">{detail.requiredApproverRoleIds.join(", ")}</td></tr>
                <tr><th>Permissions</th><td className="mono">{detail.permissionClasses?.join(", ") ?? "—"}</td></tr>
                <tr><th>Fingerprint</th><td className="mono">{detail.requestFingerprint}</td></tr>
                <tr><th>Self-approval</th><td>{detail.allowSelfApproval ? "allowed" : "forbidden"}</td></tr>
              </tbody>
            </table>
            {!detail.subjectAvailable ? (
              <div className="banner warn">{detail.resolutionBlockReason ?? "Exact subject is unavailable. Approval from Studio is disabled."}</div>
            ) : (
              <>
                <h3>Proposed operation</h3>
                <pre className="codeblock">{pretty(detail.subject)}</pre>
                {detail.diff ? (
                  <div className="diff">
                    <div>
                      <h3>Before</h3>
                      <pre className="codeblock">{pretty(detail.diff.before)}</pre>
                    </div>
                    <div>
                      <h3>After</h3>
                      <pre className="codeblock">{pretty(detail.diff.after)}</pre>
                    </div>
                  </div>
                ) : null}
              </>
            )}
            <div className="row-actions">
              <button className="btn btn-primary" type="button" disabled={!detail.resolutionEnabled || busy} onClick={() => void resolve("approved")}>Approve</button>
              <button className="btn" type="button" disabled={!detail.resolutionEnabled || busy} onClick={() => void resolve("rejected")}>Reject</button>
            </div>
            {!canReview ? <div className="empty">This session is not a host-attested reviewer. Approve still posts; the server refuses self-approval and untrusted identities.</div> : null}
            {result ? <div className="banner">{result}. An approved proposal is not yet an executed external effect.</div> : null}
            {error ? <div className="error">{error}</div> : null}
          </>
        )}
      </div>
    </div>
  );
}
