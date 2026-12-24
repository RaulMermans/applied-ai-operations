import { useEffect, useState } from "react";
import { api, type StudioPackDetail, type StudioPackRow } from "../api";
import { CopyId } from "../copy";
import { PackReadiness } from "../PackReadiness";
import { StatusBadge } from "../status";

export function PacksPage({ selectedId, companyId }: { selectedId?: string; companyId?: string }) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<StudioPackRow[] | null>(null);
  const [detail, setDetail] = useState<StudioPackDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
    api.packs(q).then((body) => setRows(body.packs)).catch((err: Error) => setError(err.message));
  }, [query]);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    api.pack(selectedId).then((body) => setDetail(body.pack)).catch((err: Error) => setError(err.message));
  }, [selectedId]);

  if (error && !rows) return <div className="error">{error}</div>;
  if (!rows) return <div className="loading">Loading capability catalog…</div>;
  return (
    <>
    <div className="split">
      <div className="panel">
        <h2>Catalog</h2>
        <div className="filters">
          <input className="input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search packs" />
        </div>
        <table className="data">
          <thead><tr><th>Pack</th><th>Version</th><th>Outcome</th><th>Compatibility</th></tr></thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={4} className="empty">No packs match.</td></tr> : rows.map((row) => (
              <tr className="clickable" key={row.identity} onClick={() => { window.location.hash = `#/packs/${encodeURIComponent(row.id)}`; }}>
                <td>{row.name}</td>
                <td className="mono">{row.version}</td>
                <td>{row.outcomeClass.replaceAll("_", " ")}</td>
                <td><StatusBadge value={row.compatibility} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>Adoption requirements</h2>
        {error ? <div className="error">{error}</div> : null}
        {!detail ? <div className="empty">Select a versioned pack. READY requires trusted registration evidence, not this catalog listing.</div> : (
          <>
            <p className="hint">{detail.businessPurpose}</p>
            <table className="kv">
              <tbody>
                <tr><th>Identity</th><td><CopyId value={detail.summary.identity} /></td></tr>
                <tr><th>Workflow</th><td className="mono">{detail.summary.workflow.id}@{detail.summary.workflow.version}</td></tr>
                <tr><th>Plan</th><td><CopyId value={detail.summary.workflow.planFingerprint} label="plan fingerprint" /></td></tr>
                <tr><th>Eval profile</th><td className="mono">{detail.summary.evalProfileRef}</td></tr>
                <tr><th>Approval</th><td>{detail.summary.requirements.approval.required ? `required (${detail.summary.requirements.approval.requiredRoleIds?.join(", ") ?? ""})` : "not required"}</td></tr>
                <tr><th>Status</th><td><StatusBadge value={detail.compatibility.status} /></td></tr>
              </tbody>
            </table>
            <div className="banner">{detail.compatibility.diagnostic}</div>
            <h3>Requirements checklist</h3>
            <table className="data">
              <thead><tr><th>Requirement</th><th>Status</th><th>Note</th></tr></thead>
              <tbody>
                {detail.compatibility.requirements.map((row) => (
                  <tr key={`${row.category}-${row.requiredRef}`}>
                    <td>{row.name}</td>
                    <td><StatusBadge value={row.status} /></td>
                    <td className="notes">{row.diagnostic ?? row.remediation ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Guided adoption</h3>
            <ul className="notes">{detail.adoption.map((item) => <li key={item}>{item}</li>)}</ul>
            <h3>Limitations</h3>
            <ul className="notes">{detail.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
          </>
        )}
      </div>
    </div>
    {detail ? <PackReadiness packIdentity={detail.summary.identity} companyId={companyId} /> : null}
    </>
  );
}
