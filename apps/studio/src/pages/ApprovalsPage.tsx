import { useEffect, useState } from "react";
import { api, type StudioApproval, type StudioApprovalDetail } from "../api";
import { CopyId } from "../copy";
import { StatusBadge } from "../status";

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function ApprovalsPage({
  selectedId,
  canReview,
  sessionId,
}: {
  selectedId?: string;
  canReview: boolean;
  sessionId?: string;
}) {
  const [rows, setRows] = useState<StudioApproval[] | null>(null);
  const [detail, setDetail] = useState<StudioApprovalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showJson, setShowJson] = useState(false);

  useEffect(() => {
    api.approvals().then((body) => setRows(body.approvals)).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    // Never leave another Approval's decision buttons on screen while this one loads or fails.
    setDetail(null);
    setError(null);
    setResult(null);
    if (!selectedId) return;
    let current = true;
    api.approval(selectedId)
      .then((body) => { if (current) setDetail(body.approval); })
      .catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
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
  const subject = detail?.subject;
  const disabledReason = !detail
    ? undefined
    : !detail.resolutionEnabled
      ? (detail.resolutionBlockReason ?? (detail.status === "pending" ? "Resolution is disabled for this record." : `This Approval is already ${detail.status}.`))
      : sessionId === detail.requestedBy.id && !detail.allowSelfApproval
        ? "Self-approval is not permitted. You requested this change; a different reviewer must decide."
        : !canReview
          ? "Reviewer role required. Sign in with the host-attested reviewer identity to decide."
          : undefined;
  return (
    <div className="split">
      <div className="panel">
        <h2>Inbox</h2>
        <table className="data">
          <thead><tr><th>Status</th><th>Change</th><th>Requester</th></tr></thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={3} className="empty">No Approval records in this project.</td></tr> : rows.map((row) => (
              <tr className="clickable" key={row.approvalId} onClick={() => { window.location.hash = `#/approvals/${row.approvalId}`; }}>
                <td><StatusBadge value={row.status} /></td>
                <td>{row.proposalSummary ?? "—"}</td>
                <td className="mono">{row.requestedBy.id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>Review</h2>
        {!detail && error ? <div className="error">{error}</div> : null}
        {!detail ? <div className="empty">Select a pending Approval. The browser never supplies reviewer authority.</div> : (
          <>
            <h3>Business change</h3>
            {detail.subjectAvailable && subject ? (
              <table className="kv">
                <tbody>
                  <tr><th>System</th><td className="mono">{subject.target?.system ?? "—"}</td></tr>
                  <tr><th>Resource</th><td className="mono">{subject.target?.resourceType}/{subject.target?.resourceId}</td></tr>
                  <tr><th>Action</th><td className="mono">{subject.operation ?? "—"}</td></tr>
                  <tr><th>Risk</th><td>{detail.permissionClasses?.join(", ") ?? "—"}</td></tr>
                </tbody>
              </table>
            ) : (
              <div className="banner warn">{detail.resolutionBlockReason ?? "Exact subject is unavailable. Approval from Studio is disabled."}</div>
            )}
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
            <table className="kv">
              <tbody>
                <tr><th>Requester</th><td className="mono">{detail.requestedBy.id}</td></tr>
                <tr><th>Run</th><td><a href={`#/runs/${detail.runId}`}>{detail.runId}</a></td></tr>
                <tr><th>Fingerprint</th><td><CopyId value={detail.requestFingerprint} label="approval fingerprint" /></td></tr>
                <tr><th>Self-approval</th><td>{detail.allowSelfApproval ? "allowed" : "forbidden"}</td></tr>
              </tbody>
            </table>
            {detail.subjectAvailable ? (
              <details className="technical" open={showJson} onToggle={(event) => setShowJson((event.target as HTMLDetailsElement).open)}>
                <summary>Technical proposal JSON</summary>
                <pre className="codeblock">{pretty(detail.subject)}</pre>
              </details>
            ) : null}
            <div className="row-actions">
              <button className="btn btn-primary" type="button" disabled={Boolean(disabledReason) || busy} aria-describedby={disabledReason ? "approval-disabled-reason" : undefined} onClick={() => void resolve("approved")}>Approve</button>
              <button className="btn" type="button" disabled={Boolean(disabledReason) || busy} aria-describedby={disabledReason ? "approval-disabled-reason" : undefined} onClick={() => void resolve("rejected")}>Reject</button>
            </div>
            {disabledReason ? <div className="empty" id="approval-disabled-reason">{disabledReason}</div> : null}
            {result ? <div className="banner">{result}. An approved proposal is not yet an executed external effect.</div> : null}
            {error ? <div className="error">{error}</div> : null}
          </>
        )}
      </div>
    </div>
  );
}
