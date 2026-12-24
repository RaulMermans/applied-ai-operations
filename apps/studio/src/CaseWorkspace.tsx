import type { StudioOutbox, StudioWorkspace } from "./api";
import { StatusBadge } from "./status";

const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
const EVIDENCE: Record<StudioOutbox["evidence"], string> = {
  pending: "No decision yet.",
  verified: "Decision matches the audit chain.",
  mismatch: "Decision does not match the audit chain. Do not rely on it.",
  unavailable: "No audit evidence is available for this decision.",
};

/** Field-level change. Values are always rendered as text. */
export function FieldDiff({ changes, label }: { changes: { path: string; proposed: unknown; approved: unknown }[]; label: string }) {
  return (
    <table className="data" aria-label={label}>
      <thead><tr><th>Field</th><th>Proposed</th><th>Approved</th></tr></thead>
      <tbody>
        {changes.map((change) => (
          <tr key={change.path}>
            <td className="mono">{change.path}</td>
            <td className="mono">{show(change.proposed)}</td>
            <td className="mono">{show(change.approved)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Artifacts are untrusted agent output: shown as plain text, never as markup. */
export function CaseWorkspace({ workspace }: { workspace: StudioWorkspace }) {
  return (
    <section className="panel" aria-label="Case workspace">
      <h2>Case workspace</h2>
      {workspace.artifacts.length === 0 ? <div className="empty">No artifacts to show.</div> : workspace.artifacts.map((artifact) => (
        <details className="technical" key={artifact.name}>
          <summary>{artifact.name}</summary>
          <table className="kv">
            <tbody>
              <tr><th>Produced by</th><td className="mono">{artifact.producer.nodeId} · step {artifact.producer.step} · attempt {artifact.producer.attempt} · revision {artifact.producer.revision}</td></tr>
              <tr><th>Recorded</th><td className="mono">{artifact.producer.recordedAt}</td></tr>
              <tr><th>Content</th><td className="mono">{artifact.contentType} · {artifact.byteSize} bytes · sha256 {artifact.sha256.slice(0, 12)}…</td></tr>
            </tbody>
          </table>
          <pre className="codeblock">{artifact.content}</pre>
        </details>
      ))}
      {workspace.withheld.length > 0 ? (
        <ul className="notes">{workspace.withheld.map((item) => <li key={item.code}>{item.count} withheld: {item.code}</li>)}</ul>
      ) : null}
    </section>
  );
}

/** What was proposed to leave AAO, and what a human let through. */
export function OutboxRecord({ outbox }: { outbox: StudioOutbox }) {
  return (
    <section className="panel" aria-label="Outbox proposal">
      <h2>Outbox proposal</h2>
      <table className="kv">
        <tbody>
          <tr><th>Decision</th><td><StatusBadge value={outbox.status} /></td></tr>
          {outbox.decidedBy ? <tr><th>Decided by</th><td className="mono">{outbox.decidedBy} · {outbox.decidedAt}</td></tr> : null}
          {outbox.reason ? <tr><th>Reason</th><td>{outbox.reason}</td></tr> : null}
          <tr><th>Evidence</th><td>{EVIDENCE[outbox.evidence]}</td></tr>
        </tbody>
      </table>
      {outbox.changes.length > 0 ? <FieldDiff changes={outbox.changes} label="Approved changes" /> : null}
      {outbox.status === "approved" && outbox.changes.length === 0 ? <div className="empty">Approved exactly as proposed.</div> : null}
      <details className="technical">
        <summary>{outbox.approved === undefined ? "Proposed payload" : "Approved payload"}</summary>
        <pre className="codeblock">{JSON.stringify(outbox.approved ?? outbox.proposed, null, 2)}</pre>
      </details>
    </section>
  );
}
