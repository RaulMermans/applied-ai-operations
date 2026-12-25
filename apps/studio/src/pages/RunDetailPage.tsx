import { useEffect, useMemo, useState } from "react";
import { api, StudioApiError, type StudioMutationResult, type StudioRunDetail, type StudioWorkflowNode } from "../api";
import { CaseWorkspace, OutboxRecord } from "../CaseWorkspace";
import { CopyId } from "../copy";
import { ExecutionBanner, isActive } from "../Execution";
import { NodeInspector } from "../NodeInspector";
import { RunEvidence } from "../RunEvidence";
import { StatusBadge } from "../status";
import { WorkflowCanvas, type GraphMode } from "../WorkflowCanvas";

function classifyExternal(action: NonNullable<StudioRunDetail["durable"]>["externalActions"] extends (infer T)[] | undefined ? T : never): string {
  if (!action) return "unavailable";
  if (action.outcome?.status === "confirmed") return "Executed and verified";
  if (action.outcome?.status === "unknown") return "External outcome unknown";
  if (action.outcome?.status === "effect_unconfirmed") return "Effect not locally confirmed";
  if (action.outcome?.status === "provider_rejected") return "Failed before effect";
  if (action.outcome?.status === "not_attempted" && action.intentStatus === "recorded") return "Authorized but not executed";
  if (action.recoveryStatus === "unresolved") return "External outcome unknown";
  return action.outcome?.status ?? action.intentStatus ?? "Awaiting authorization";
}

export function RunDetailPage({
  runId,
  canExecute: mayExecute,
  ownerOnly,
  refreshKey,
}: {
  runId: string;
  canExecute: boolean;
  /** Hosted mode: the signed-in person. Only the requester of a Run may continue it. */
  ownerOnly?: string;
  refreshKey: number;
}) {
  const [detail, setDetail] = useState<StudioRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | undefined>();
  const [mode, setMode] = useState<GraphMode>("execution");
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canExecute = mayExecute && (ownerOnly === undefined || detail?.durable?.requester?.id === ownerOnly);

  useEffect(() => {
    let current = true;
    setError(null);
    api.run(runId).then((body) => {
      if (!current) return;
      setDetail(body);
      setSelected(body.summary.currentNodeId ?? body.workflow?.nodes[0]?.id);
    }).catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [runId, refreshKey]);

  const working = isActive(detail?.execution);
  useEffect(() => {
    if (!working) return;
    // A worker changes the Run in another process, so follow it until it stops.
    const timer = setInterval(() => { api.run(runId).then(setDetail).catch((err: unknown) => {
      // A short outage keeps the last state. A refusal means that this session may not see it any more.
      if (err instanceof StudioApiError && (err.status === 403 || err.status === 404)) { setDetail(null); setError(err.message); }
    }); }, 2_000);
    return () => clearInterval(timer);
  }, [runId, working]);

  const overlay = useMemo(() => {
    const map: Record<string, { status?: string; planned?: boolean; executed?: boolean; waiting?: boolean; unresolved?: boolean; evidenceUnavailable?: boolean }> = {};
    if (detail && !detail.advanced && detail.operations.length === 0) {
      for (const node of detail.workflow?.nodes ?? []) {
        map[node.id] = { evidenceUnavailable: true, planned: true };
      }
    }
    for (const node of detail?.advanced?.nodes ?? []) {
      map[node.nodeId] = { status: node.status, planned: node.planned, executed: node.executed };
    }
    for (const operation of detail?.operations ?? []) {
      map[operation.nodeId] = { ...map[operation.nodeId], executed: true, status: operation.outcome ?? operation.status };
    }
    const waiting = detail?.summary.status === "WAITING" || detail?.summary.status === "WAITING_FOR_APPROVAL";
    if (detail?.summary.currentNodeId) {
      map[detail.summary.currentNodeId] = {
        ...map[detail.summary.currentNodeId],
        status: detail.summary.status,
        waiting,
      };
    }
    const unresolved = detail?.durable?.externalActions?.some((item) => item.outcome?.status === "unknown" || item.outcome?.status === "effect_unconfirmed" || item.recoveryStatus === "unresolved") === true;
    if (unresolved) {
      for (const node of detail?.workflow?.nodes ?? []) {
        if (node.kind === "tool" && (node.permissionClasses ?? []).includes("external_side_effect")) {
          map[node.id] = { ...map[node.id], unresolved: true };
        }
      }
    }
    return map;
  }, [detail]);

  const act = async (send: (id: string) => Promise<StudioMutationResult>) => {
    setBusy(true);
    setActionError(null);
    try {
      const result = await send(runId);
      setDetail(await api.run(runId));
      if (result.failureCode) setActionError(`${result.status}: ${result.failureCode}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "The request failed");
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="error">{error}</div>;
  if (!detail) return <div className="loading">Loading run…</div>;
  const run = detail.summary;
  const durable = detail.durable;
  const node = detail.workflow?.nodes.find((item) => item.id === selected);
  const observed = detail.advanced?.nodes?.find((item) => item.nodeId === selected);
  const nodeOps = detail.operations.filter((item) => item.nodeId === selected);
  const unresolved = durable?.externalActions?.some((item) => item.outcome?.status === "unknown" || item.outcome?.status === "effect_unconfirmed" || item.recoveryStatus === "unresolved");
  const waiting = run.status === "WAITING" || run.status === "WAITING_FOR_APPROVAL";
  const decision = detail.outbox?.find((item) => item.approvalId === durable?.wait?.approvalId);
  // After a crash the Run is still RUNNING. If its job is parked, only a person can continue the write.
  const interrupted = run.status === "RUNNING" && detail.execution?.state === "parked";
  const failedWrite = (run.status === "FAILED" || interrupted) && detail.outbox?.some((item) => item.status === "approved")
    ? durable?.externalActions?.find((item) => item.outcome?.status !== "confirmed")
    : undefined;
  const retryNote = !failedWrite ? undefined
    : failedWrite.outcome?.reasonCode === "PRECONDITION_FAILED" ? "The record changed after the proposal was made. Start a new Run. Nothing was written."
      : unresolved || interrupted || failedWrite.outcome?.reasonCode === "VERIFIED_NOT_APPLIED" ? "The write was approved, but its result is unknown. Retry reads the record first. It writes only if the change is not there. The approved payload stays the same and needs no new approval."
        : `The write was approved, but the provider refused it${failedWrite.outcome?.reasonCode ? ` (${failedWrite.outcome.reasonCode})` : ""}. Nothing was changed. Retry sends the same approved payload and needs no new approval.`;
  const canRetry = Boolean(failedWrite) && failedWrite!.outcome?.reasonCode !== "PRECONDITION_FAILED";
  const execution = detail.execution;
  // While a worker owns the next step, the job explains the Run. The text below is for a Run that waits for a person.
  const continuationBlock = working ? null : retryNote ? retryNote : unresolved
    ? "External outcome is unresolved. Studio will not replay the action."
    : waiting && decision?.status === "approved"
      ? "Approved, not resumed. The requester can resume it. Nothing has been sent yet."
    : waiting
      ? "This Run is waiting. Resume is refused while the Approval is pending or after a rejection; the original requester identity is required."
      : run.status === "FAILED" && /APPROVAL_REJECTED|rejected/i.test(`${durable?.failure?.code ?? ""} ${durable?.failure?.message ?? ""}`)
        ? "Approval was rejected. The Run cannot continue on this proposal."
        : run.status === "COMPLETED"
          ? "This Run is already complete."
          : null;
  return (
    <div className="inspector">
      <header className="exec-header">
        <div>
          <h2>{detail.workflow?.name ?? run.workflowId}</h2>
          <p className="mono run-id"><CopyId value={run.runId} label="run id" /></p>
        </div>
        <div className="exec-meta">
          <StatusBadge value={run.status} />
          <span>Requester {durable?.requester?.id ?? "—"}</span>
          <span>Started {run.startedAt ?? "unknown"}</span>
          <span>Completed {run.finishedAt ?? "—"}</span>
          <span>Current {run.currentNodeId ?? "—"}</span>
          <span>Evidence {detail.evidenceKind.replaceAll("_", " ")}</span>
          <span>Trace {run.traceHealth ?? "unavailable"}</span>
          {execution?.workerId ? <span>Worker {execution.workerId} · attempt {execution.attempt}{execution.reclaimedFromWorkerId ? ` · took over from ${execution.reclaimedFromWorkerId}` : ""}</span> : null}
        </div>
        <div className="row-actions">
          {waiting && durable?.wait?.approvalId ? <a className="btn" href={`#/approvals/${durable.wait.approvalId}`}>Open approval</a> : null}
          {working ? null : canRetry ? (
            <button className="btn btn-primary" type="button" disabled={!canExecute || busy} onClick={() => void act(api.retryExternal)}>
              {busy ? "Checking…" : "Retry approved write"}
            </button>
          ) : (
            <button className="btn btn-primary" type="button" disabled={!canExecute || busy || Boolean(unresolved) || run.status === "COMPLETED"} onClick={() => void act(api.resumeRun)}>
              {busy ? "Resuming…" : unresolved ? "Resume unavailable" : "Resume"}
            </button>
          )}
        </div>
      </header>
      {execution && execution.state !== "done" ? <ExecutionBanner job={execution} /> : null}
      {continuationBlock ? <div className="banner">{continuationBlock}</div> : null}
      {!canExecute ? <div className="banner">{ownerOnly ? "Only the requester of this Run can resume or retry it." : "Resume uses the original requester host. Sign in with that identity; the reviewer is not substituted."}</div> : null}
      {unresolved && !canRetry && !working ? <div className="banner warn">An external outcome is unresolved. Studio will not offer a generic retry. Inspect the journaled action and recover through the canonical host if the provider state is known.</div> : null}
      {actionError ? <div className="error">{actionError}</div> : null}
      <div className="inspector-grid">
        <section className="panel canvas-panel">
          <h2>Execution graph</h2>
          {detail.workflow ? (
            <WorkflowCanvas
              workflow={detail.workflow}
              overlay={overlay}
              selectedId={selected}
              onSelect={(item: StudioWorkflowNode) => setSelected(item.id)}
              mode={mode}
              onModeChange={setMode}
              currentNodeId={run.currentNodeId}
              initialFocus="waitpoint"
            />
          ) : <div className="empty">Compiled workflow is unavailable for overlay.</div>}
          <h2>Attempt timeline</h2>
          {detail.operations.length === 0 && !detail.advanced?.attempts?.length ? (
            <div className="empty">No attempt timeline. Missing traces are not fabricated; durable operations appear here when recorded.</div>
          ) : (
            <ol className="timeline">
              {(detail.advanced?.attempts?.length ? detail.advanced.attempts : detail.operations.map((item) => ({
                nodeId: item.nodeId,
                attempt: item.attempt,
                status: item.outcome ?? item.status,
                startedAt: item.startedAt,
                durationMs: null as number | null,
              }))).map((item, index) => (
                <li key={`${item.nodeId}-${item.attempt}-${index}`}>
                  <button type="button" className="linkish" onClick={() => setSelected(item.nodeId)}>
                    {item.nodeId} · attempt {item.attempt} · {item.status}
                    {item.durationMs == null ? "" : ` · ${item.durationMs}ms`}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
        <aside className="panel">
          <h2>Context</h2>
          {detail.workflow ? (
            <NodeInspector
              workflow={detail.workflow}
              node={node}
              overlay={selected ? overlay[selected] : undefined}
              mode={mode}
              extra={{
                attempts: observed?.attemptCount ?? nodeOps.length,
                durationMs: observed?.durationMs ?? null,
                diagnostics: [
                  ...(observed?.diagnostics ?? []),
                  observed && detail.nodeTokenUsage[observed.nodeId] ? `tokens ${detail.nodeTokenUsage[observed.nodeId]}` : "",
                  ...(durable?.wait && node && durable.wait.nodeId === node.id ? [`approval ${durable.wait.approvalId}`] : []),
                ].filter(Boolean),
              }}
            />
          ) : <div className="empty">Compiled workflow is unavailable.</div>}
        </aside>
      </div>
      <div className="panel">
        <h2>External actions</h2>
        {!durable?.externalActions?.length ? <div className="empty">No journaled external actions.</div> : (
          <table className="data">
            <thead><tr><th>State</th><th>Tool</th><th>Operation</th><th>Target</th><th>Approval</th><th>Intent</th><th>Provider</th><th>Outcome</th></tr></thead>
            <tbody>
              {durable.externalActions.map((action) => (
                <tr key={action.toolExecutionId} className={action.outcome?.status === "unknown" || action.outcome?.status === "effect_unconfirmed" ? "warn-row" : undefined}>
                  <td>{classifyExternal(action)}</td>
                  <td className="mono">{action.toolRef ? `${action.toolRef.id}@${action.toolRef.version}` : "—"}</td>
                  <td className="mono">{action.operation}</td>
                  <td className="mono">{action.target.resourceId}</td>
                  <td className="mono">{action.approvalId ?? "—"}</td>
                  <td>{action.intentStatus ?? "—"}</td>
                  <td>{action.providerInvocationState ?? "—"}</td>
                  <td><StatusBadge value={action.outcome?.status ?? "unavailable"} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {detail.workspace ? <CaseWorkspace workspace={detail.workspace} proposalShown={Boolean(detail.outbox?.length)} /> : null}
      {detail.outbox?.map((item) => <OutboxRecord key={item.approvalId} outbox={item} />)}
      <RunEvidence detail={detail} onSelectNode={setSelected} />
    </div>
  );
}
