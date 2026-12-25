import { useEffect, useState } from "react";
import { api, type StudioApproval, type StudioApprovalDetail, type StudioDecisionResult, type StudioFieldValue } from "../api";
import { CaseWorkspace, FieldDiff, OutboxRecord, RemoteRequest } from "../CaseWorkspace";
import { CopyId } from "../copy";
import { StatusBadge } from "../status";

/** Says what happened after the decision, and never implies an external effect that is not confirmed. */
function outcomeOf(decision: StudioDecisionResult): string {
  if (!decision.resumed) return "An approved proposal is not yet an executed external effect.";
  if (decision.resumed.status === "QUEUED") return "The change is queued. A worker applies exactly the approved payload.";
  if (decision.resumed.status === "COMPLETED") return "The Run continued automatically and the change was applied.";
  return "The Run continued automatically, but the change is not confirmed. Open the Run to check it. The approval stays valid.";
}

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function ApprovalsPage({
  selectedId,
  canReview,
  canExecute = false,
  sessionId,
  hosted = false,
}: {
  selectedId?: string;
  canReview: boolean;
  canExecute?: boolean;
  sessionId?: string;
  hosted?: boolean;
}) {
  const [rows, setRows] = useState<StudioApproval[] | null>(null);
  const [detail, setDetail] = useState<StudioApprovalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, StudioFieldValue>>({});
  const [reason, setReason] = useState("");
  const resetDraft = () => { setEditing(false); setDraft({}); setReason(""); };

  useEffect(() => {
    api.approvals().then((body) => setRows(body.approvals)).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    // Never leave another Approval's decision buttons on screen while this one loads or fails.
    setDetail(null);
    setError(null);
    setResult(null);
    resetDraft();
    if (!selectedId) return;
    let current = true;
    api.approval(selectedId)
      .then((body) => { if (current) setDetail(body.approval); })
      .catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [selectedId]);

  const editable = detail?.outbox?.editable ?? [];
  const changes = editable
    .filter((field) => field.path in draft && draft[field.path] !== field.value)
    .map((field) => ({ path: field.path, proposed: field.value, approved: draft[field.path]! }));

  const resolve = async (decision: "approved" | "rejected" | "edited") => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const confirmed = decision === "edited"
        ? await api.editAndApprove(detail.approvalId, detail.requestFingerprint, changes.map(({ path, approved }) => ({ path, value: approved })), reason.trim())
        : await api.resolveApproval(detail.approvalId, decision, detail.requestFingerprint, detail.outbox ? reason.trim() : undefined);
      setResult(`${confirmed.status}${decision === "edited" ? " with edits" : ""} by ${confirmed.resolvedBy?.id ?? "reviewer"}. ${outcomeOf(confirmed)}`);
      resetDraft();
      setDetail((await api.approval(detail.approvalId)).approval);
      setRows((await api.approvals()).approvals);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resolution failed");
    } finally {
      setBusy(false);
    }
  };

  const sendRemote = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      await api.requestRemote(detail.approvalId);
      setDetail((await api.approval(detail.approvalId)).approval);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The request could not be sent");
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
          ? hosted ? "Reviewer role required. Your organization gives it to you." : "Reviewer role required. Sign in with the host-attested reviewer identity to decide."
          : undefined;
  // An Outbox decision that departs from the proposal must say why. Other Approvals keep their one-click decision.
  const needsReason = Boolean(detail?.outbox) && !reason.trim();
  const editReason = disabledReason
    ?? (changes.length === 0 ? "Change at least one field to approve with edits." : needsReason ? "Give a reason for the change." : undefined);
  const rejectReason = disabledReason ?? (needsReason ? "Give a reason to reject." : undefined);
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
            {detail.subjectAvailable && !(detail.outbox && detail.workspace) ? (
              <details className="technical" open={showJson} onToggle={(event) => setShowJson((event.target as HTMLDetailsElement).open)}>
                <summary>Technical proposal JSON</summary>
                <pre className="codeblock">{pretty(detail.subject)}</pre>
              </details>
            ) : null}
            {detail.workspace ? <CaseWorkspace workspace={detail.workspace} proposalShown={Boolean(detail.outbox)} /> : null}
            {detail.outbox && detail.status !== "pending" ? <OutboxRecord outbox={detail.outbox} /> : null}
            {detail.outbox && detail.status === "pending" && (detail.outbox.remote || detail.outbox.autoResume) ? (
              <div className="banner">
                {detail.outbox.remote ? <p><RemoteRequest remote={detail.outbox.remote} />{canExecute && (!hosted || sessionId === detail.requestedBy.id) ? <> <button className="btn" type="button" disabled={busy} onClick={() => void sendRemote()}>Send new links</button></> : null}</p> : null}
                {detail.outbox.autoResume ? <p>This Workflow continues as soon as the change is approved.</p> : null}
              </div>
            ) : null}
            {detail.outbox && detail.status === "pending" ? (
              <div className="decision">
                {editing ? (
                  <>
                    {editable.map((field) => (
                      <label key={field.path}>
                        <span className="mono">{field.path}</span>
                        <select className="select" value={JSON.stringify(draft[field.path] ?? field.value)} disabled={busy} onChange={(event) => setDraft({ ...draft, [field.path]: JSON.parse(event.target.value) as StudioFieldValue })}>
                          {field.allowedValues.map((value) => <option key={String(value)} value={JSON.stringify(value)}>{String(value)}</option>)}
                        </select>
                      </label>
                    ))}
                    {changes.length > 0 ? <FieldDiff changes={changes} label="Changes to approve" /> : null}
                  </>
                ) : null}
                {!disabledReason ? (
                  <label>
                    <span>Reason (required to edit or reject)</span>
                    <textarea className="input" rows={2} maxLength={1000} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />
                  </label>
                ) : null}
              </div>
            ) : null}
            <div className="row-actions">
              {editing ? (
                <>
                  <button className="btn btn-primary" type="button" disabled={Boolean(editReason) || busy} aria-describedby={editReason ? "approval-disabled-reason" : undefined} onClick={() => void resolve("edited")}>Approve with edits</button>
                  <button className="btn" type="button" disabled={busy} onClick={() => { setEditing(false); setDraft({}); }}>Discard edits</button>
                </>
              ) : (
                <>
                  <button className="btn btn-primary" type="button" disabled={Boolean(disabledReason) || busy} aria-describedby={disabledReason ? "approval-disabled-reason" : undefined} onClick={() => void resolve("approved")}>Approve</button>
                  {editable.length > 0 ? <button className="btn" type="button" disabled={Boolean(disabledReason) || busy} aria-describedby={disabledReason ? "approval-disabled-reason" : undefined} onClick={() => setEditing(true)}>Edit proposal</button> : null}
                  <button className="btn" type="button" disabled={Boolean(rejectReason) || busy} aria-describedby={rejectReason ? "approval-disabled-reason" : undefined} onClick={() => void resolve("rejected")}>Reject</button>
                </>
              )}
            </div>
            {(editing ? editReason : rejectReason) ? <div className="empty" id="approval-disabled-reason">{editing ? editReason : rejectReason}</div> : null}
            {result ? <div className="banner" role="status">{result}</div> : null}
            {error ? <div className="error">{error}</div> : null}
          </>
        )}
      </div>
    </div>
  );
}
