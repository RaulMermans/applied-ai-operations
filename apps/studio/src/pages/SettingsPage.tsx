import { useEffect, useState } from "react";
import { api, type StudioSession, type StudioSettings } from "../api";
import { AdminPanel } from "../AdminPanel";
import { CopyId } from "../copy";
import { StatusBadge } from "../status";

export function SettingsPage({ session }: { session: StudioSession | null }) {
  const [data, setData] = useState<StudioSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.settings().then(setData).catch((err: Error) => setError(err.message));
  }, []);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="loading">Loading project information…</div>;
  return (
    <div className="split">
      <div className="panel">
        <h2>Identity</h2>
        <table className="kv">
          <tbody>
            <tr><th>Name</th><td>{data.project.name}</td></tr>
            <tr><th>Identity</th><td><CopyId value={data.project.id} /></td></tr>
            <tr><th>Framework</th><td className="mono">{data.project.frameworkVersion ?? "—"}</td></tr>
            <tr><th>Readiness</th><td><StatusBadge value={data.project.readiness} /></td></tr>
            <tr><th>Execution</th><td>{data.project.executionMode}</td></tr>
            <tr><th>Durability</th><td>{data.project.durabilityBackend} {data.project.durabilityRoot ?? ""}</td></tr>
            <tr><th>Live providers</th><td><StatusBadge value={data.liveProviderVerification} /></td></tr>
          </tbody>
        </table>
        <h3>Session</h3>
        <table className="kv">
          <tbody>
            <tr><th>Principal</th><td className="mono">{session?.identity.id ?? "—"}</td></tr>
            {session?.member ? <tr><th>Tenant</th><td>{session.member.tenant.name} <span className="mono">({session.member.tenant.id})</span></td></tr> : null}
            {session?.member ? <tr><th>Roles</th><td>{session.member.roles.join(", ")}</td></tr> : <tr><th>Authority</th><td>{session?.identity.authority ?? "—"}</td></tr>}
            <tr><th>Execute</th><td>{session?.capabilities.execute ? "yes" : "no"}</td></tr>
            <tr><th>Review</th><td>{session?.capabilities.resolveApprovals ? "yes" : "no"}</td></tr>
          </tbody>
        </table>
        {session?.member?.roles.includes("admin") ? <AdminPanel ownId={session.identity.id} /> : null}
      </div>
      <div className="panel">
        <h2>Governance</h2>
        <p className="hint">{data.governance.studioAuthority}</p>
        <p className="hint">{data.governance.selfApproval}</p>
        <h3>Permission classes</h3>
        <p className="mono hint">{data.permissionClasses.join(" · ")}</p>
        <h3>Trusted host</h3>
        <p className="hint">{data.operations.enabled ? data.operations.reason : data.operations.reason}</p>
        {data.operations.requester ? <p className="hint">Requester {data.operations.requester.id} · {data.operations.requester.hostEntry}</p> : null}
        {data.operations.reviewer ? <p className="hint">Reviewer {data.operations.reviewer.id} · {data.operations.reviewer.hostEntry}</p> : null}
        <h3>Evidence sources</h3>
        <table className="data">
          <thead><tr><th>Source</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>
            {data.evidenceSources.map((item) => (
              <tr key={item.sourceId}><td>{item.sourceId}</td><td><StatusBadge value={item.status} /></td><td className="notes">{item.diagnostic ?? "—"}</td></tr>
            ))}
          </tbody>
        </table>
        <h3>Limitations</h3>
        <ul className="notes">{data.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
      </div>
    </div>
  );
}
