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

type Artifact = StudioWorkspace["artifacts"][number];
const PROPOSAL_FILE = "proposed-crm-update.json";
const MAX_FINDINGS = 40;

function Provenance({ artifact }: { artifact: Artifact }) {
  return (
    <table className="kv">
      <tbody>
        <tr><th>Produced by</th><td className="mono">{artifact.producer.nodeId} · step {artifact.producer.step} · attempt {artifact.producer.attempt} · revision {artifact.producer.revision}</td></tr>
        <tr><th>Recorded</th><td className="mono">{artifact.producer.recordedAt}</td></tr>
        <tr><th>Content</th><td className="mono">{artifact.contentType} · {artifact.byteSize} bytes · sha256 {artifact.sha256.slice(0, 12)}…</td></tr>
      </tbody>
    </table>
  );
}

/** `insufficientEvidence` becomes "Insufficient evidence". */
const label = (key: string) => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function FindingValue({ value }: { value: unknown }) {
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (value === null || value === "") return <>—</>;
  if (Array.isArray(value)) {
    return value.length === 0 ? <>None</> : <ul className="chips">{value.map((item, index) => <li key={index}>{show(item)}</li>)}</ul>;
  }
  return <>{show(value)}</>;
}

function parseFindings(content: string): [string, unknown][] | undefined {
  try {
    const value: unknown = JSON.parse(content);
    const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
    return entries.length > 0 && entries.length <= MAX_FINDINGS ? entries : undefined;
  } catch {
    return undefined;
  }
}

/** Findings as rows. Content that is not a small JSON object falls back to plain text. */
function Findings({ artifact }: { artifact: Artifact }) {
  const entries = parseFindings(artifact.content);
  if (!entries) return <ArtifactText artifact={artifact} />;
  return (
    <section className="finding-card" aria-label="Findings">
      <h3>Findings</h3>
      <table className="kv findings">
        <tbody>{entries.map(([key, value]) => <tr key={key}><th>{label(key)}</th><td><FindingValue value={value} /></td></tr>)}</tbody>
      </table>
      <details className="technical">
        <summary>Raw {artifact.name}</summary>
        <Provenance artifact={artifact} />
        <pre className="codeblock">{artifact.content}</pre>
      </details>
    </section>
  );
}

function ArtifactText({ artifact, title = artifact.name, open = false }: { artifact: Artifact; title?: string; open?: boolean }) {
  return (
    <details className="technical" open={open}>
      <summary>{title}</summary>
      <Provenance artifact={artifact} />
      <pre className="codeblock">{artifact.content}</pre>
    </details>
  );
}

/**
 * Artifacts are untrusted agent output: shown as text, never as markup.
 * `proposalShown` means the page already renders the proposal itself, so its
 * file moves to a collapsed "Raw payload" at the end.
 */
export function CaseWorkspace({ workspace, proposalShown = false }: { workspace: StudioWorkspace; proposalShown?: boolean }) {
  const raw = proposalShown ? workspace.artifacts.find((item) => item.name === PROPOSAL_FILE) : undefined;
  return (
    <section className="panel" aria-label="Case workspace">
      <h2>Case workspace</h2>
      {workspace.artifacts.length === 0 ? <div className="empty">No artifacts to show.</div> : null}
      {workspace.artifacts.filter((item) => item !== raw).map((artifact) => artifact.name === "findings.json"
        ? <Findings key={artifact.name} artifact={artifact} />
        : <ArtifactText key={artifact.name} artifact={artifact} open={artifact.name === "brief.md"} />)}
      {raw ? <ArtifactText artifact={raw} title="Raw payload" /> : null}
      {workspace.withheld.length > 0 ? (
        <ul className="notes">{workspace.withheld.map((item) => <li key={item.code}>{item.count} withheld: {item.code}</li>)}</ul>
      ) : null}
    </section>
  );
}

const CHANNEL: Record<string, string> = { studio: "Studio", "remote-link": "Remote link", "remote-webhook": "Remote webhook callback" };
const BASIS: Record<string, string> = {
  not_invoked: "the first attempt was never sent",
  provider_rejected: "the provider had refused the first attempt",
  verified_not_applied: "a read showed the change was not there",
  verified_applied: "a read showed the change was already there, so nothing was sent again",
};

/** Whether a remote reviewer was asked. Never shows a link. */
export function RemoteRequest({ remote }: { remote: NonNullable<StudioOutbox["remote"]> }) {
  return remote.status === "sent"
    ? <>Sent to {remote.reviewerId} at {remote.attemptedAt}. Links expire at {remote.expiresAt}.</>
    : <>Delivery to {remote.reviewerId} failed at {remote.attemptedAt}. The Run is still waiting.</>;
}

function continuation(outbox: StudioOutbox): string | undefined {
  if (outbox.resumed) return outbox.resumed.trigger === "approval" ? `Automatically by ${outbox.resumed.by} at ${outbox.resumed.at}` : `By ${outbox.resumed.by} at ${outbox.resumed.at}`;
  if (outbox.status === "approved") return outbox.autoResume ? "Approved, not resumed. The requester can resume it." : "Approved. Waiting for the requester to resume.";
  if (outbox.status === "pending") return outbox.autoResume ? "Automatic after approval" : "Manual, by the requester";
  return undefined;
}

/** What was proposed to leave AAO, and what a human let through. */
export function OutboxRecord({ outbox }: { outbox: StudioOutbox }) {
  const resume = continuation(outbox);
  return (
    <section className="panel" aria-label="Outbox proposal">
      <h2>Outbox proposal</h2>
      <table className="kv">
        <tbody>
          <tr><th>Decision</th><td><StatusBadge value={outbox.status} /></td></tr>
          {outbox.decidedBy ? <tr><th>Decided by</th><td className="mono">{outbox.decidedBy} · {outbox.decidedAt}</td></tr> : null}
          {outbox.channel ? <tr><th>Decided in</th><td>{CHANNEL[outbox.channel] ?? outbox.channel}</td></tr> : null}
          {outbox.reason ? <tr><th>Reason</th><td>{outbox.reason}</td></tr> : null}
          {outbox.remote ? <tr><th>Remote request</th><td><RemoteRequest remote={outbox.remote} /></td></tr> : null}
          {resume ? <tr><th>Resume</th><td>{resume}</td></tr> : null}
          {outbox.retries?.map((item) => <tr key={item.retry}><th>Retry {item.retry}</th><td>By {item.by} at {item.at}: {BASIS[item.basis] ?? item.basis}.</td></tr>)}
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
