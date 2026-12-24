import { useEffect, useState } from "react";
import { api, type StudioCompanies, type StudioReadinessReport } from "./api";
import { CopyId } from "./copy";
import { StatusBadge } from "./status";

/** Per-company registration evidence for one pack. Readiness is reported by the server, never inferred here. */
export function PackReadiness({ packIdentity, companyId }: { packIdentity: string; companyId?: string }) {
  const [companies, setCompanies] = useState<StudioCompanies | null>(null);
  const [report, setReport] = useState<StudioReadinessReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.companies().then(setCompanies).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    setReport(null);
    if (!companyId) return;
    let current = true;
    setError(null);
    api.packReadiness(companyId, packIdentity)
      .then((body) => { if (current) setReport(body.report); })
      .catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [companyId, packIdentity]);

  const rows = companies?.compatibility.filter((row) => row.packIdentity === packIdentity) ?? [];
  const company = companies?.companies.find((item) => item.companyId === companyId);
  return (
    <section className="panel" aria-label="Company readiness">
      <h2>Company readiness</h2>
      {error ? <div className="error">{error}</div> : null}
      {companies?.unavailableReason ? <div className="empty">{companies.unavailableReason}</div> : null}
      {companies && !companies.unavailableReason ? (
        <table className="data">
          <thead><tr><th>Company</th><th>Status</th><th>Verified</th><th>Note</th></tr></thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={4} className="empty">No company evidence for this pack.</td></tr> : rows.map((row) => (
              <tr key={row.companyId}>
                <td><a href={`#/packs/${encodeURIComponent(packIdentity)}/${encodeURIComponent(row.companyId)}`}>{row.companyId}</a></td>
                <td><StatusBadge value={row.status} /></td>
                <td>{row.verified ? "yes" : "no"}</td>
                <td className="notes">{row.diagnostic ?? row.reasonCode ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {report ? (
        <>
          <h3>{report.companyDisplayName ?? report.companyId}</h3>
          <table className="kv">
            <tbody>
              <tr><th>Readiness</th><td><StatusBadge value={report.status} /> <span className="mono">{report.reasonCode ?? ""}</span></td></tr>
              <tr><th>Workflow</th><td className="mono">{report.workflowId}@{report.workflowVersion}</td></tr>
              <tr><th>Proofs</th><td>{company?.enabledProofs.join(", ") || "—"}</td></tr>
              <tr><th>Models</th><td className="mono">{company?.modelBindingRefs.join(", ") || "—"}</td></tr>
              {company ? <tr><th>Config</th><td><CopyId value={company.configurationFingerprint} label="configuration fingerprint" /></td></tr> : null}
            </tbody>
          </table>
          <table className="data">
            <thead><tr><th>Requirement</th><th>Status</th><th>Note</th></tr></thead>
            <tbody>
              {report.requirements.map((row) => (
                <tr key={`${row.category}-${row.requiredRef}`}>
                  <td>{row.name}<br /><span className="mono">{row.requiredRef}</span></td>
                  <td><StatusBadge value={row.status} /></td>
                  <td className="notes">{[row.diagnostic ?? row.reasonCode, row.remediation].filter(Boolean).join(" ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report.diagnostics.length ? <ul className="notes">{report.diagnostics.map((item, index) => <li key={index}>{item.code}: {item.message} {item.remediation ?? ""}</li>)}</ul> : null}
          <h3>Next steps</h3>
          <ul className="notes">{report.nextSteps.map((item) => <li key={item}>{item}</li>)}</ul>
        </>
      ) : null}
    </section>
  );
}
