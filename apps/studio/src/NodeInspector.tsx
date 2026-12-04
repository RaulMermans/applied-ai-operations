import { useState } from "react";
import type { StudioWorkflow, StudioWorkflowNode } from "./api";
import { CopyId } from "./copy";
import { humanNodeLabel } from "./graph-layout";
import { nodePurpose, type GraphMode, type NodeOverlay } from "./graph-semantics";

export function NodeInspector({
  workflow,
  node,
  overlay,
  mode,
  extra,
}: {
  workflow: StudioWorkflow;
  node?: StudioWorkflowNode;
  overlay?: NodeOverlay;
  mode: GraphMode;
  extra?: { attempts?: number; durationMs?: number | null; diagnostics?: string[] };
}) {
  const [open, setOpen] = useState(false);
  if (!node) {
    return <div className="empty">Select a node on the compiled graph. Layout is presentation only and is not an execution source.</div>;
  }
  const executed = overlay?.executed === true;
  return (
    <>
      <table className="kv">
        <tbody>
          <tr><th>Name</th><td>{humanNodeLabel(node)}</td></tr>
          <tr><th>Kind</th><td>{node.kind.replaceAll("_", " ")}</td></tr>
          <tr><th>Purpose</th><td>{nodePurpose(node)}</td></tr>
          {mode !== "architecture" ? (
            <>
              <tr><th>State</th><td>{executed ? "Executed" : overlay?.waiting ? "Waiting" : overlay?.unresolved ? "Unresolved" : overlay?.evidenceUnavailable ? "Evidence unavailable" : "Not observed"}</td></tr>
              <tr><th>Recorded</th><td>{overlay?.status ?? "—"}</td></tr>
              <tr><th>Attempts</th><td>{extra?.attempts ?? "—"}</td></tr>
              <tr><th>Duration</th><td>{extra?.durationMs == null ? "unknown" : `${extra.durationMs} ms`}</td></tr>
            </>
          ) : null}
          <tr><th>Tool</th><td className="mono">{node.toolRef ?? "—"}</td></tr>
          <tr><th>Model</th><td className="mono">{node.modelPolicyId ?? "—"}</td></tr>
          <tr><th>Permissions</th><td className="mono">{node.permissionClasses?.join(", ") ?? "—"}</td></tr>
          <tr><th>Reviewers</th><td className="mono">{node.requiredApproverRoleIds?.join(", ") ?? "—"}</td></tr>
        </tbody>
      </table>
      {extra?.diagnostics?.length ? <ul className="notes">{extra.diagnostics.map((item) => <li key={item}>{item}</li>)}</ul> : null}
      <details className="technical" open={open} onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
        <summary>Technical identifiers</summary>
        <table className="kv">
          <tbody>
            <tr><th>Node id</th><td><CopyId value={node.id} label="node id" /></td></tr>
            <tr><th>Plan</th><td><CopyId value={workflow.planFingerprint} label="plan fingerprint" /></td></tr>
          </tbody>
        </table>
      </details>
    </>
  );
}
