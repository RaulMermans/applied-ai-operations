import { useEffect, useState } from "react";
import { api, type StudioProject, type StudioWorkflow } from "../api";
import { StatusBadge } from "../status";
import { WorkflowCanvas } from "../WorkflowCanvas";

export function WorkflowsPage({
  selectedId,
  project,
  canExecute,
}: {
  selectedId?: string;
  project: StudioProject | null;
  canExecute: boolean;
}) {
  const [workflows, setWorkflows] = useState<StudioWorkflow[] | null>(null);
  const [detail, setDetail] = useState<StudioWorkflow | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | undefined>();
  const [input, setInput] = useState('{\n  "accountId": "acc001",\n  "scenario": "well_supported"\n}');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.workflows().then((body) => setWorkflows(body.workflows)).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    api.workflow(selectedId).then((body) => setDetail(body.workflow)).catch((err: Error) => setError(err.message));
  }, [selectedId]);

  const start = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const parsed = JSON.parse(input) as Record<string, unknown>;
      const result = await api.startRun(detail.workflowId, parsed);
      window.location.hash = `#/runs/${result.runId}`;
    } catch (err) {
      setError(err instanceof SyntaxError ? "Input must be valid JSON." : err instanceof Error ? err.message : "Start failed");
    } finally {
      setBusy(false);
    }
  };

  if (error && !workflows) return <div className="error">{error}</div>;
  if (!workflows) return <div className="loading">Loading workflows…</div>;
  const node = detail?.nodes.find((item) => item.id === selectedNode);
  const operational = project?.operations.enabled === true;
  return (
    <div className="explorer">
      <div className="panel">
        <h2>Registered workflows</h2>
        <table className="data">
          <thead><tr><th>Name</th><th>Version</th><th>Readiness</th><th>Fingerprint</th></tr></thead>
          <tbody>
            {workflows.map((workflow) => (
              <tr className="clickable" key={workflow.workflowId} onClick={() => { window.location.hash = `#/workflows/${workflow.workflowId}`; }}>
                <td>{workflow.name}</td>
                <td className="mono">{workflow.version}</td>
                <td><StatusBadge value={project?.registeredWorkflows.find((item) => item.id === workflow.workflowId)?.status ?? "NOT_VERIFIED"} /></td>
                <td className="mono" title={workflow.planFingerprint}>{workflow.planFingerprint.slice(0, 16)}…</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detail ? (
        <>
          <div className="split">
            <div className="panel canvas-panel">
              <h2>{detail.name} · compiled graph</h2>
              <WorkflowCanvas workflow={detail} selectedId={selectedNode} onSelect={(item) => setSelectedNode(item.id)} />
            </div>
            <div className="panel">
              <h2>Node</h2>
              {!node ? <div className="empty">Select a node on the compiled graph. This graph is inspection only.</div> : (
                <table className="kv">
                  <tbody>
                    <tr><th>ID</th><td className="mono">{node.id}</td></tr>
                    <tr><th>Kind</th><td>{node.kind}</td></tr>
                    <tr><th>Tool</th><td className="mono">{node.toolRef ?? "—"}</td></tr>
                    <tr><th>Model</th><td className="mono">{node.modelPolicyId ?? "—"}</td></tr>
                    <tr><th>Approval roles</th><td className="mono">{node.requiredApproverRoleIds?.join(", ") ?? "—"}</td></tr>
                    <tr><th>Permissions</th><td className="mono">{node.permissionClasses?.join(", ") ?? "—"}</td></tr>
                  </tbody>
                </table>
              )}
              <table className="kv">
                <tbody>
                  <tr><th>Plan</th><td className="mono">{detail.planFingerprint}</td></tr>
                  <tr><th>Tools</th><td className="mono">{detail.toolRefs.join(", ") || "—"}</td></tr>
                  <tr><th>Models</th><td className="mono">{detail.modelPolicyRefs.join(", ") || "—"}</td></tr>
                </tbody>
              </table>
            </div>
          </div>
          <div className="panel">
            <h2>Start run</h2>
            {!operational ? (
              <div className="empty">{project?.operations.reason ?? "This host is inspection-only. Configure a trusted project host to execute."}</div>
            ) : !canExecute ? (
              <div className="empty">This session can inspect but cannot start Workflows. Sign in with the host-attested requester token.</div>
            ) : (
              <>
                <p className="hint">Input is validated as JSON and executed through the trusted host. Approval waitpoints are not bypassed.</p>
                <textarea className="input json" value={input} onChange={(event) => setInput(event.target.value)} aria-label="Workflow input JSON" />
                <div className="row-actions">
                  <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void start()}>{busy ? "Starting…" : "Run workflow"}</button>
                </div>
              </>
            )}
            {error ? <div className="error">{error}</div> : null}
            {notice ? <div className="empty">{notice}</div> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
