import { useEffect, useMemo, useState } from "react";
import { api, type StudioEvalSuite, type StudioEvalSuiteRow } from "../api";
import { StatusBadge } from "../status";

export function EvaluationsPage({
  selectedId,
  caseId,
  canExecute,
}: {
  selectedId?: string;
  caseId?: string;
  canExecute: boolean;
}) {
  const [suites, setSuites] = useState<StudioEvalSuiteRow[] | null>(null);
  const [suite, setSuite] = useState<StudioEvalSuite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState("");

  useEffect(() => {
    api.evaluations().then((body) => setSuites(body.suites)).catch((err: Error) => setError(err.message));
  }, []);
  useEffect(() => {
    if (!selectedId) { setSuite(null); return; }
    api.evaluation(selectedId).then((body) => setSuite(body.suite)).catch((err: Error) => setError(err.message));
  }, [selectedId]);

  const selectedCase = useMemo(() => suite?.cases.find((item) => item.caseId === caseId) ?? suite?.cases.find((item) => !item.matched) ?? suite?.cases[0], [suite, caseId]);

  const run = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError(null);
    try {
      setSuite((await api.runEvaluation(selectedId)).suite);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Evaluation failed");
    } finally {
      setBusy(false);
    }
  };

  if (error && !suites) return <div className="error">{error}</div>;
  if (!suites) return <div className="loading">Loading evaluation lab…</div>;
  const mismatches = suite?.cases.filter((item) => item.expectation === "MISMATCHED") ?? [];
  const expectedDenials = suite?.cases.filter((item) => item.matched && item.expectedStatus === "failed") ?? [];
  const visibleCases = (suite?.cases ?? []).filter((item) => {
    if (!verdict) return true;
    if (verdict === "mismatch") return item.expectation === "MISMATCHED";
    if (verdict === "expected_denial") return item.matched && item.expectedStatus === "failed";
    if (verdict === "matched") return item.expectation === "MATCHED" && item.expectedStatus !== "failed";
    return true;
  });
  return (
    <>
      <div className="split">
        <div className="panel">
          <h2>Registered suites</h2>
          <table className="data">
            <thead><tr><th>Suite</th><th>Dataset</th><th>Mode</th><th>Executed here</th></tr></thead>
            <tbody>
              {suites.length === 0 ? <tr><td colSpan={4} className="empty">No host-registered evaluation suites are visible.</td></tr> : suites.map((row) => (
                <tr className="clickable" key={row.id} onClick={() => { window.location.hash = `#/evaluations/${row.id}`; }}>
                  <td>{row.name}</td>
                  <td className="mono">{row.dataset}</td>
                  <td>{row.mode}</td>
                  <td>{row.executed ? "yes" : "baseline only"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel">
          <h2>Suite</h2>
          {!suite ? <div className="empty">Select a registered suite. Evaluation is not execution authority.</div> : (
            <>
              <p className="hint">{suite.graderNote}</p>
              <table className="kv">
                <tbody>
                  <tr><th>Dataset</th><td className="mono">{suite.dataset.id}@{suite.dataset.version}</td></tr>
                  <tr><th>Cases</th><td>{suite.summary?.casesTotal ?? suite.cases.length}</td></tr>
                  <tr><th>Matched</th><td>{suite.summary?.expectationsMatched ?? "—"}</td></tr>
                  <tr><th>Mismatched</th><td>{suite.summary?.expectationsMismatched ?? "—"}</td></tr>
                  <tr><th>Errors</th><td>{suite.summary?.expectationErrors ?? "—"}</td></tr>
                  <tr><th>Raw failed</th><td>{suite.summary?.rawStatuses.failed ?? "—"} (includes expected denials)</td></tr>
                  <tr><th>Gate</th><td>{suite.gate ? `${suite.gate.outcome}${suite.gate.passed ? "" : ` · ${suite.gate.hardFailures.join(", ")}`}` : "Not executed in this process"}</td></tr>
                </tbody>
              </table>
              <div className="row-actions">
                <button className="btn btn-primary" type="button" disabled={!canExecute || busy} onClick={() => void run()}>
                  {busy ? "Running…" : "Run offline suite"}
                </button>
              </div>
              {!canExecute ? <div className="empty">Running the suite requires the requester session. Inspection of the approved baseline does not.</div> : null}
              <div className="banner">{suite.provenance}</div>
            </>
          )}
        </div>
      </div>
      {suite ? (
        <div className="split">
          <div className="panel">
            <h2>Cases</h2>
            <p className="hint">{mismatches.length} mismatched · {expectedDenials.length} expected safety denials that MATCHED. Match rate is not model accuracy.</p>
            <div className="filters">
              <select className="select" value={verdict} onChange={(event) => setVerdict(event.target.value)} aria-label="Filter evaluation cases">
                <option value="">All cases</option>
                <option value="mismatch">Mismatches</option>
                <option value="expected_denial">Expected safety denials</option>
                <option value="matched">Other MATCHED</option>
              </select>
            </div>
            <table className="data">
              <thead><tr><th>Case</th><th>Expected</th><th>Observed</th><th>Verdict</th></tr></thead>
              <tbody>
                {visibleCases.map((row) => (
                  <tr className={`clickable ${row.expectation === "MISMATCHED" ? "warn-row" : ""}`} key={row.caseId} onClick={() => { window.location.hash = `#/evaluations/${suite.suiteId}/${encodeURIComponent(row.caseId)}`; }}>
                    <td className="mono">{row.caseId}</td>
                    <td>{row.expectedStatus}</td>
                    <td>{row.actualStatus}</td>
                    <td><StatusBadge value={row.expectation} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {suite.comparison ? (
              <>
                <h3>Baseline {suite.comparison.baselineId}@{suite.comparison.baselineVersion}</h3>
                <table className="data">
                  <thead><tr><th>Classification</th><th>Count</th></tr></thead>
                  <tbody>
                    {Object.entries(suite.comparison.summary).map(([key, value]) => (
                      <tr key={key}><td>{key}</td><td>{value}</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : <div className="empty">No candidate comparison until this process runs the suite against the approved baseline.</div>}
          </div>
          <div className="panel">
            <h2>Case detail</h2>
            {!selectedCase ? <div className="empty">Select a case.</div> : (
              <>
                <table className="kv">
                  <tbody>
                    <tr><th>Case</th><td className="mono">{selectedCase.caseId}</td></tr>
                    <tr><th>Eval</th><td className="mono">{selectedCase.evalRef}</td></tr>
                    <tr><th>Grader</th><td className="mono">{selectedCase.graderRef}</td></tr>
                    <tr><th>Expected</th><td>{selectedCase.expectedStatus} {selectedCase.expectedReasonCodes?.join(", ") ?? ""}</td></tr>
                    <tr><th>Observed</th><td>{selectedCase.actualStatus} {selectedCase.reasonCodes.join(", ")}</td></tr>
                    <tr><th>Verdict</th><td><StatusBadge value={selectedCase.expectation} /></td></tr>
                  </tbody>
                </table>
                <div className="banner">{selectedCase.investigation}</div>
                {suite.comparison?.findings.filter((item) => item.caseId === selectedCase.caseId).map((item) => (
                  <div className="banner warn" key={item.classification}>{item.severity} {item.classification} {item.reasonCodes.join(", ")}</div>
                ))}
              </>
            )}
            {error ? <div className="error">{error}</div> : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
