import type { ReactNode } from "react";
import type { StudioRunDetail } from "./api";
import { StatusBadge } from "./status";

function Table({ head, empty, children }: { head: string[]; empty: string; children: ReactNode[] }) {
  return (
    <table className="data">
      <thead><tr>{head.map((label) => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>{children.length === 0 ? <tr><td colSpan={head.length} className="empty">{empty}</td></tr> : children}</tbody>
    </table>
  );
}

const ms = (value: number | null | undefined) => (value == null ? "—" : `${value} ms`);

/** Read-only projection of canonical Run evidence. Counts and token wording are formatted by the server. */
export function RunEvidence({ detail, onSelectNode }: { detail: StudioRunDetail; onSelectNode: (nodeId: string) => void }) {
  const { summary, advanced, inspection } = detail;
  const nodes = advanced?.nodes ?? [];
  const attempts = advanced?.attempts ?? [];
  const unattributed = advanced?.unattributedEvents ?? [];
  const trace = inspection?.trace;
  return (
    <>
      <section className="panel" aria-label="Execution summary">
        <h2>Execution summary</h2>
        <table className="kv">
          <tbody>
            <tr><th>Status</th><td><StatusBadge value={summary.status} /> <span className="mono">{summary.statusSource}{summary.statusReason ? ` · ${summary.statusReason}` : ""}</span></td></tr>
            <tr><th>Workflow</th><td className="mono">{summary.workflowId}@{summary.workflowVersion}</td></tr>
            <tr><th>Company</th><td className="mono">{summary.companyId ?? "—"}</td></tr>
            <tr><th>Pack</th><td className="mono">{summary.packIdentity ?? "—"}</td></tr>
            {advanced ? (
              <>
                <tr><th>Evidence</th><td><StatusBadge value={advanced.evidenceHealth ?? "unavailable"} /></td></tr>
                <tr><th>Plan nodes</th><td>{nodes.filter((item) => item.executed).length} / {nodes.filter((item) => item.planned).length} observed</td></tr>
              </>
            ) : null}
            {detail.counters.map((row) => <tr key={row.label}><th>{row.label}</th><td>{row.value}</td></tr>)}
          </tbody>
        </table>
        {!advanced ? <div className="empty">Node attempts, counters and token accounting require canonical Trace evidence. No figures are shown rather than reconstructed ones.</div> : null}
        {inspection?.diagnostics.length ? <ul className="notes">{inspection.diagnostics.map((item) => <li key={item}>{item}</li>)}</ul> : null}
      </section>
      {advanced ? (
        <>
          <section className="panel" aria-label="Node execution map">
            <h2>Node execution map</h2>
            <Table head={["Node", "Kind", "Status", "Executions", "Attempts", "Retries", "Tool / model policy", "Tokens", "Approval", "Duration"]} empty="No plan nodes.">
              {nodes.map((item) => (
                <tr key={item.nodeId}>
                  <td><button type="button" className="linkish" onClick={() => onSelectNode(item.nodeId)}>{item.nodeId}</button></td>
                  <td>{item.nodeKind}</td>
                  <td><StatusBadge value={item.status} /></td>
                  <td>{item.executionCount}</td>
                  <td>{item.attemptCount}</td>
                  <td>{item.scheduledRetries}</td>
                  <td className="mono">{item.toolRef ?? item.modelPolicyRef ?? "—"}</td>
                  <td>{detail.nodeTokenUsage[item.nodeId] ?? "—"}</td>
                  <td>{item.approvalStatus ? <StatusBadge value={item.approvalStatus} /> : "—"}</td>
                  <td>{ms(item.durationMs)}</td>
                </tr>
              ))}
            </Table>
          </section>
          <section className="panel" aria-label="Node attempts">
            <h2>Node attempts ({attempts.length}{advanced.attemptsTruncated ? ", truncated" : ""})</h2>
            <Table head={["Node", "Step", "Attempt", "Outcome", "Started", "Duration", "Tool calls", "Model calls", "Reason", "Recovery"]} empty="No node attempts observed for this Run.">
              {attempts.map((item) => (
                <tr key={item.spanId}>
                  <td className="mono">{item.nodeId}</td>
                  <td>{item.step}</td>
                  <td>{item.attempt}</td>
                  <td><StatusBadge value={item.status} /></td>
                  <td className="mono">{item.startedAt ?? "—"}</td>
                  <td>{ms(item.durationMs)}</td>
                  <td>{item.toolPhysicalInvocations}</td>
                  <td>{item.modelInvocations}</td>
                  <td className="mono">{item.reasonCode ?? "—"}</td>
                  <td>{item.recoveryReplay ? "Recovery replay" : "—"}</td>
                </tr>
              ))}
            </Table>
            {unattributed.length ? (
              <>
                <h3>Unattributed evidence ({unattributed.length})</h3>
                <ul className="notes">{unattributed.map((item) => <li key={item.sequence}>seq {item.sequence}: {item.type}{item.nodeId ? ` (${item.nodeId})` : ""}</li>)}</ul>
              </>
            ) : null}
          </section>
          <section className="panel" aria-label="Run diagnostics">
            <h2>Run diagnostics</h2>
            <Table head={["Code", "Severity", "Observed", "Suggested check"]} empty="No execution diagnostics flagged for this Run.">
              {(advanced.diagnostics ?? []).map((item, index) => (
                <tr key={`${item.code}-${index}`}>
                  <td className="mono">{item.code}</td>
                  <td>{item.severity}</td>
                  <td>{item.observed} {item.explanation}</td>
                  <td>{item.suggestedCheck}</td>
                </tr>
              ))}
            </Table>
          </section>
        </>
      ) : null}
      <section className="panel" aria-label="Trace timeline">
        <h2>Trace timeline{trace ? ` (${trace.returnedEventCount} of ${trace.eventCount}${trace.truncated ? ", truncated" : ""})` : ""}</h2>
        {trace?.diagnostics.length ? <ul className="notes">{trace.diagnostics.map((item, index) => <li key={index}>{item.code}: {item.message}</li>)}</ul> : null}
        <Table
          head={["Seq", "Time", "Event", "Node", "Outcome", "Detail"]}
          empty={(trace?.health ?? summary.traceHealth) === "corrupt" ? "Trace events are withheld because Trace integrity is corrupt." : "No Trace events are available for this Run."}
        >
          {(trace?.events ?? []).map((item) => (
            <tr key={item.sequence}>
              <td>{item.sequence}</td>
              <td className="mono">{item.occurredAt}</td>
              <td className="mono">{item.type}</td>
              <td className="mono">{item.nodeId ?? "—"}</td>
              <td>{item.status ?? "—"}</td>
              <td className="mono">{item.reasonCode ?? item.toolRef ?? item.modelPolicyRef ?? item.approvalId ?? "—"}</td>
            </tr>
          ))}
        </Table>
      </section>
      <section className="panel" aria-label="Run approvals">
        <h2>Approvals</h2>
        <Table head={["Approval", "Status", "Node", "Requester", "Required roles", "Resolution"]} empty="No known Approval records for this Run.">
          {(inspection?.approvals ?? []).map((item) => (
            <tr key={item.approvalId}>
              <td><a href={`#/approvals/${item.approvalId}`}>{item.approvalId}</a></td>
              <td><StatusBadge value={item.status} /></td>
              <td className="mono">{item.nodeId}</td>
              <td className="mono">{item.requestedBy.id}</td>
              <td className="mono">{item.requiredApproverRoleIds.join(", ")}</td>
              <td>{item.resolvedBy ? `${item.resolvedBy.id} · ${item.resolvedAt ?? "time unknown"}` : "Pending human decision"}</td>
            </tr>
          ))}
        </Table>
      </section>
      <section className="panel" aria-label="Run evaluations">
        <h2>Evaluations</h2>
        <Table head={["Profile", "Status", "Execution", "Cases", "Baseline"]} empty="No evaluation records for this Run.">
          {(inspection?.evaluations ?? []).map((item) => (
            <tr key={item.evalProfileRef}>
              <td className="mono">{item.evalProfileRef}</td>
              <td><StatusBadge value={item.status} /></td>
              <td>{item.executed ? "Executed report" : "Registered profile only (not run)"}</td>
              <td>{item.executed && item.totalCases !== undefined ? `${item.passedCases ?? "unknown"} / ${item.totalCases}` : "—"}</td>
              <td>{item.baselineComparisonStatus ?? "—"}</td>
            </tr>
          ))}
        </Table>
      </section>
    </>
  );
}
