import { useEffect, useState } from "react";
import { api, type StudioIntegrationDetail } from "../api";
import { CopyId } from "../copy";
import { StatusBadge } from "../status";

export function IntegrationsPage({ selectedId }: { selectedId?: string }) {
  const [rows, setRows] = useState<StudioIntegrationDetail[] | null>(null);
  const [live, setLive] = useState("");
  const [detail, setDetail] = useState<StudioIntegrationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.integrations().then((body) => {
      setRows(body.details);
      setLive(body.liveProviderVerification);
    }).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    api.integration(selectedId).then((body) => setDetail(body.integration)).catch((err: Error) => setError(err.message));
  }, [selectedId]);

  if (error && !rows) return <div className="error">{error}</div>;
  if (!rows) return <div className="loading">Loading integrations…</div>;
  return (
    <div className="split">
      <div className="panel">
        <h2>Providers</h2>
        <p className="hint">Catalog, project declaration, and trusted-host registration are distinct. Environment variables are not connectivity.</p>
        <div className="banner">Live provider verification: <strong>{live}</strong></div>
        <table className="data">
          <thead><tr><th>Integration</th><th>Kind</th><th>Readiness</th><th>Evidence</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr className="clickable" key={row.id} onClick={() => { window.location.hash = `#/integrations/${row.id}`; }}>
                <td>{row.id}</td>
                <td>{row.kind}</td>
                <td><StatusBadge value={row.status} /></td>
                <td className="notes">{row.declaredByProject ? "declared" : "catalog"}{row.hostRegistered ? " · host plan" : ""}{row.connectivityVerified ? "" : " · not probed"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>Detail</h2>
        {!detail ? <div className="empty">Select an integration. Studio never loads plugins or stores credentials.</div> : (
          <>
            <table className="kv">
              <tbody>
                <tr><th>Identity</th><td><CopyId value={detail.identity} /></td></tr>
                <tr><th>Version</th><td className="mono">{detail.version}</td></tr>
                <tr><th>Purpose</th><td>{detail.purpose}</td></tr>
                <tr><th>Catalog</th><td>{detail.catalog ? "Available" : "No"}</td></tr>
                <tr><th>Declared</th><td>{detail.declaredByProject ? "Project manifest" : "Not declared"}</td></tr>
                <tr><th>Registered</th><td>{detail.hostRegistered ? "Compiled plan + trusted host loaded" : "Not evidenced"}</td></tr>
                <tr><th>Conformance</th><td>Not verified</td></tr>
                <tr><th>Connectivity</th><td>{detail.probe.status}: {detail.probe.reason}</td></tr>
                <tr><th>Live execution</th><td>{detail.liveExecutionVerified ? "Verified" : "Not verified"}</td></tr>
                <tr><th>Permissions</th><td className="mono">{detail.permissionClasses.join(", ") || "—"}</td></tr>
                <tr><th>Workflows</th><td>{detail.associatedWorkflows.length ? detail.associatedWorkflows.map((id) => <a key={id} href={`#/workflows/${id}`}>{id}</a>) : "—"}</td></tr>
              </tbody>
            </table>
            <h3>Capabilities</h3>
            <ul className="notes">{detail.capabilities.map((item) => <li key={item} className="mono">{item}</li>)}</ul>
            <h3>Setup</h3>
            <ul className="notes">{detail.setup.map((item) => <li key={item}>{item}</li>)}</ul>
            <h3>Requirements</h3>
            <ul className="notes">{detail.requirements.map((item) => (
              <li key={item.name}>{item.name}{item.envNames ? ` · env names ${item.envNames.join(", ")}` : ""} — {item.note}</li>
            ))}</ul>
            <h3>Remediation</h3>
            <ul className="notes">{detail.remediation.map((item) => <li key={item}>{item}</li>)}</ul>
            <h3>Limitations</h3>
            <ul className="notes">{detail.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
            {detail.operationalFailures.length ? <><h3>Diagnostics</h3><ul className="notes">{detail.operationalFailures.map((item) => <li key={item}>{item}</li>)}</ul></> : null}
          </>
        )}
      </div>
    </div>
  );
}
