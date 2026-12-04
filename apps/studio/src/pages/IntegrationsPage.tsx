import { useEffect, useState } from "react";
import { api, type StudioIntegration } from "../api";
import { StatusBadge } from "../status";

export function IntegrationsPage() {
  const [rows, setRows] = useState<StudioIntegration[] | null>(null);
  const [live, setLive] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.integrations().then((body) => {
      setRows(body.integrations);
      setLive(body.liveProviderVerification);
    }).catch((err: Error) => setError(err.message));
  }, []);
  if (error) return <div className="error">{error}</div>;
  if (!rows) return <div className="loading">Loading integrations…</div>;
  return (
    <>
      <div className="banner">Live provider verification: <strong>{live}</strong>. Configured environment variables are not operational proof.</div>
      <div className="panel" style={{ marginTop: 16 }}>
        <h2>Declared tools and providers</h2>
        <table className="data">
          <thead><tr><th>ID</th><th>Kind</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="mono">{row.id}</td>
                <td>{row.kind}</td>
                <td><StatusBadge value={row.status} /></td>
                <td>{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
