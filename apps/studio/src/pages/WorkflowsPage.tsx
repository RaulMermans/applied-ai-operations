import { useEffect, useState } from "react";
import { api, type StudioWorkflow } from "../api";

export function WorkflowsPage({ selectedId }: { selectedId?: string }) {
  const [workflows, setWorkflows] = useState<StudioWorkflow[] | null>(null);
  const [detail, setDetail] = useState<StudioWorkflow | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.workflows().then((body) => setWorkflows(body.workflows)).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    api.workflow(selectedId).then((body) => setDetail(body.workflow)).catch((err: Error) => setError(err.message));
  }, [selectedId]);
  if (error) return <div className="error">{error}</div>;
  if (!workflows) return <div className="loading">Loading workflows…</div>;
  return (
    <>
      <div className="panel">
        <h2>Registered workflows</h2>
        <table className="data">
          <thead><tr><th>Name</th><th>ID</th><th>Version</th><th>Plan</th><th>Tools / models</th></tr></thead>
          <tbody>
            {workflows.map((workflow) => (
              <tr className="clickable" key={`${workflow.workflowId}@${workflow.version}`} onClick={() => { window.location.hash = `#/workflows/${workflow.workflowId}`; }}>
                <td>{workflow.name}</td>
                <td className="mono">{workflow.workflowId}</td>
                <td className="mono">{workflow.version}</td>
                <td className="mono" title={workflow.planFingerprint}>{workflow.planFingerprint.slice(0, 16)}…</td>
                <td className="mono">{[...workflow.toolRefs, ...workflow.modelPolicyRefs].join(", ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detail ? (
        <div className="panel">
          <h2>Compiled plan · {detail.name}</h2>
          <table className="kv">
            <tbody>
              <tr><th>Fingerprint</th><td className="mono">{detail.planFingerprint}</td></tr>
              <tr><th>Nodes</th><td>{detail.nodeCount}</td></tr>
            </tbody>
          </table>
          <table className="data">
            <thead><tr><th>Node</th><th>Kind</th></tr></thead>
            <tbody>
              {detail.nodes.map((node) => (
                <tr key={node.id}><td className="mono">{node.id}</td><td>{node.kind}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
