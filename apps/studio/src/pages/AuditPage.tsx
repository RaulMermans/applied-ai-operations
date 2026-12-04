import { useEffect, useState } from "react";
import { api, type StudioAuditEvent } from "../api";
import { StatusBadge } from "../status";

export function AuditPage() {
  const [events, setEvents] = useState<StudioAuditEvent[] | null>(null);
  const [source, setSource] = useState<string>("");
  const [type, setType] = useState("");
  const [runId, setRunId] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams();
    if (type) params.set("type", type);
    if (runId) params.set("runId", runId);
    const query = params.toString() ? `?${params}` : "";
    api.audit(query).then((body) => {
      setEvents(body.events);
      setSource(body.source);
    }).catch((err: Error) => setError(err.message));
  }, [type, runId]);

  if (error) return <div className="error">{error}</div>;
  if (!events) return <div className="loading">Loading audit…</div>;
  return (
    <>
      <div className="filters">
        <input className="input" placeholder="Filter by run id" value={runId} onChange={(event) => setRunId(event.target.value)} aria-label="Filter audit by run" />
        <input className="input" placeholder="Filter by event type" value={type} onChange={(event) => setType(event.target.value)} aria-label="Filter audit by type" />
      </div>
      {source !== "configured" ? <div className="banner">No Audit source is configured for this project. Events are never manufactured from the browser.</div> : null}
      <div className="panel">
        <h2>Authoritative audit records</h2>
        <p className="hint">A hash-chained local audit log is tamper-evident on an honest host, not independently tamper-proof against a compromised machine.</p>
        <table className="data">
          <thead><tr><th>When</th><th>Type</th><th>Actor</th><th>Run</th><th>Outcome</th><th>Integrity</th></tr></thead>
          <tbody>
            {events.length === 0 ? <tr><td colSpan={6} className="empty">No audit events for the current filter.</td></tr> : events.map((event) => (
              <tr className="clickable" key={event.eventId} onClick={() => { if (event.runId) window.location.hash = `#/runs/${event.runId}`; }}>
                <td className="mono">{event.occurredAt}</td>
                <td>{event.type}</td>
                <td className="mono">{event.actor?.id ?? "—"}</td>
                <td className="mono">{event.runId ?? "—"}</td>
                <td>{event.outcome ?? "—"}</td>
                <td><StatusBadge value={event.integrity} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
