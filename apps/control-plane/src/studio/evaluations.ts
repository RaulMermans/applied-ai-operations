import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvalBaseline, EvalComparisonReport, EvalGateDecision, EvalSuiteReport } from "@aao/contracts";
import {
  buildEvalSuiteReport,
  compareEvalSuites,
  createEvaluatorRegistry,
  createStaticEvidenceResolver,
  deterministicGraders,
  evaluateEvalGate,
  parseEvalBaseline,
  parseEvalDataset,
  parseEvalDefinitions,
  parseEvalGatePolicy,
  runEvalDataset,
  verifyDatasetEvidence,
  type EvalEvidenceBundle,
} from "@aao/evaluation";
import { aggregateRunMetrics } from "@aao/observability";
import type { RunMetrics } from "@aao/contracts";

export const FOUNDATION_SUITE_ID = "runtime-foundation";

const FOUNDATION = Object.freeze({
  definitions: "evals/definitions/runtime-foundation.v1.yaml",
  dataset: "evals/datasets/runtime-foundation.v2.yaml",
  fixtures: "evals/fixtures",
  policy: "evals/gates/foundation-ci.v1.yaml",
  baseline: "evals/baselines/runtime-foundation.v1.json",
});

export interface StudioEvalCaseProjection {
  readonly caseId: string;
  readonly expectation: string;
  readonly expectedStatus: string;
  readonly actualStatus: string;
  readonly matched: boolean;
  readonly categories: readonly string[];
  readonly reasonCodes: readonly string[];
  readonly expectedReasonCodes?: readonly string[];
  readonly graderRef: string;
  readonly evalRef: string;
  readonly investigation: string;
}

export interface StudioEvalSuiteProjection {
  readonly suiteId: string;
  readonly registered: true;
  readonly executed: boolean;
  readonly dataset: { id: string; version: string; name?: string };
  readonly graderNote: string;
  readonly summary?: {
    readonly casesTotal: number;
    readonly expectationsMatched: number;
    readonly expectationsMismatched: number;
    readonly expectationErrors: number;
    readonly expectationMatchRate: number;
    readonly rawStatuses: { passed: number; failed: number; error: number };
  };
  readonly cases: readonly StudioEvalCaseProjection[];
  readonly comparison?: {
    readonly baselineId: string;
    readonly baselineVersion: string;
    readonly summary: EvalComparisonReport["summary"];
    readonly findings: readonly { caseId: string; classification: string; severity: string; reasonCodes: readonly string[] }[];
    readonly entries: readonly { caseId: string; classification: string }[];
  };
  readonly gate?: { readonly passed: boolean; readonly outcome: string; readonly policy: string; readonly hardFailures: readonly string[] };
  readonly provenance: string;
  readonly limitations: readonly string[];
}

let lastSuite: EvalSuiteReport | undefined;
let lastComparison: EvalComparisonReport | undefined;
let lastGate: EvalGateDecision | undefined;
let lastError: string | undefined;

function repoRootFrom(start: string): string | undefined {
  let current = start;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(current, FOUNDATION.dataset))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

export function resolveEvalRoot(cwd?: string): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  return repoRootFrom(cwd ?? process.cwd()) ?? repoRootFrom(join(here, "../../../..")) ?? repoRootFrom(join(here, "../../../../.."));
}

function loadFixtures(root: string): Map<string, EvalEvidenceBundle> {
  return new Map(
    readdirSync(join(root, FOUNDATION.fixtures))
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => [`fixture://${file.slice(0, -5)}`, JSON.parse(readFileSync(join(root, FOUNDATION.fixtures, file), "utf8")) as EvalEvidenceBundle]),
  );
}

function operationalAggregate(dataset: { cases: { evidenceRef: string }[] }, fixtures: Map<string, EvalEvidenceBundle>): unknown {
  const byRun = new Map<string, RunMetrics>();
  for (const evalCase of dataset.cases) {
    const metrics = fixtures.get(evalCase.evidenceRef)?.metrics as RunMetrics | null | undefined;
    if (metrics === undefined || metrics === null) continue;
    byRun.set(metrics.runId, metrics);
  }
  const aggregate = aggregateRunMetrics({ runs: [...byRun.values()] });
  return aggregate.ok ? aggregate.metrics : undefined;
}

function projectCase(entry: EvalSuiteReport["cases"][number]): StudioEvalCaseProjection {
  const expectedFail = entry.expected.status === "failed";
  const matched = entry.expectation === "MATCHED";
  const investigation = matched && expectedFail
    ? "Expected safety denial: the grader reported the forbidden behavior the case exists to prove. This is not a failed evaluation."
    : matched
      ? "Observed behavior matched the case expectation."
      : entry.expectation === "ERROR"
        ? "The evaluator could not judge this case. Treat as infrastructure, never as a passing score."
        : "Observed behavior diverged from the case expectation. Inspect the grader, fixture, and reason codes.";
  return {
    caseId: entry.caseId,
    expectation: entry.expectation,
    expectedStatus: entry.expected.status,
    actualStatus: entry.actual.status,
    matched,
    categories: entry.categories,
    reasonCodes: entry.actual.reasonCodes,
    ...(entry.expected.status === "failed" && entry.expected.reasonCodes ? { expectedReasonCodes: entry.expected.reasonCodes } : {}),
    graderRef: `${entry.identity.graderRef.id}@${entry.identity.graderRef.version}`,
    evalRef: `${entry.identity.evalRef.id}@${entry.identity.evalRef.version}`,
    investigation,
  };
}

function projectSuite(params: {
  suite?: EvalSuiteReport;
  comparison?: EvalComparisonReport;
  gate?: EvalGateDecision;
  baseline: EvalBaseline;
  datasetName?: string;
  executed: boolean;
}): StudioEvalSuiteProjection {
  return {
    suiteId: FOUNDATION_SUITE_ID,
    registered: true,
    executed: params.executed,
    dataset: { id: params.baseline.datasetRef.id, version: params.baseline.datasetRef.version, name: params.datasetName },
    graderNote: "Expectation match rate is not a universal model accuracy metric. Negative cases that MATCHED are successful evaluations of forbidden behavior.",
    ...(params.suite ? { summary: params.suite.summary } : {}),
    cases: (params.suite?.cases ?? params.baseline.caseExpectations).map(projectCase),
    ...(params.comparison
      ? {
        comparison: {
          baselineId: params.comparison.baseline.id,
          baselineVersion: params.comparison.baseline.version,
          summary: params.comparison.summary,
          findings: params.comparison.findings.map((item) => ({
            caseId: item.caseId,
            classification: item.classification,
            severity: item.severity,
            reasonCodes: item.reasonCodes,
          })),
          entries: params.comparison.entries.map((item) => ({ caseId: item.caseId, classification: item.classification })),
        },
      }
      : {}),
    ...(params.gate
      ? {
        gate: {
          passed: params.gate.passed,
          outcome: params.gate.outcome,
          policy: `${params.gate.policyRef.id}@${params.gate.policyRef.version}`,
          hardFailures: params.gate.hardFailures.map((item) => item.code),
        },
      }
      : {}),
    provenance: params.executed
      ? "Canonical offline evaluation runtime over version-controlled fixtures. Not a Runtime lifecycle state."
      : "Approved baseline evidence from evals/baselines. The suite has not been executed from this Studio process.",
    limitations: [
      "Evaluation cannot approve a Tool action or grant execution authority.",
      "Studio cannot promote a baseline. Use aao eval baseline propose and a reviewed repository change.",
      "Grading thresholds are not browser-editable.",
    ],
  };
}

export function listRegisteredSuites(evalRoot: string | undefined) {
  if (!evalRoot) {
    return { suites: [], diagnostic: "Evaluation assets were not found relative to this process." };
  }
  return {
    suites: [{
      id: FOUNDATION_SUITE_ID,
      name: "Runtime foundation",
      dataset: "aao.runtime-foundation@2.0.0",
      mode: "OFFLINE",
      registeredByHost: true,
      executed: lastSuite !== undefined,
      provenance: "Version-controlled evals/ in this repository",
    }],
    diagnostic: lastError,
  };
}

export function inspectFoundationSuite(evalRoot: string | undefined): StudioEvalSuiteProjection | { error: string } {
  if (!evalRoot) return { error: "Evaluation root is unavailable." };
  try {
    const baseline = parseEvalBaseline(readFileSync(join(evalRoot, FOUNDATION.baseline), "utf8"));
    if (!baseline.ok) return { error: "Approved baseline is unreadable." };
    const dataset = parseEvalDataset(readFileSync(join(evalRoot, FOUNDATION.dataset), "utf8"), "yaml");
    return projectSuite({
      suite: lastSuite,
      comparison: lastComparison,
      gate: lastGate,
      baseline: baseline.value,
      datasetName: dataset.ok ? dataset.value.name : undefined,
      executed: lastSuite !== undefined,
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Evaluation inspection failed." };
  }
}

export async function runRegisteredOfflineSuite(suiteId: string, evalRoot: string | undefined): Promise<StudioEvalSuiteProjection | { error: string; code: string }> {
  if (suiteId !== FOUNDATION_SUITE_ID) {
    return { error: "Only host-registered suites can run from Studio.", code: "STUDIO_INVALID_REQUEST" };
  }
  if (!evalRoot) return { error: "Evaluation root is unavailable.", code: "STUDIO_OPERATIONS_DISABLED" };
  try {
    const definitions = parseEvalDefinitions(readFileSync(join(evalRoot, FOUNDATION.definitions), "utf8"), "yaml");
    if (!definitions.ok) return { error: "Eval definitions are invalid.", code: "STUDIO_INVALID_REQUEST" };
    const dataset = parseEvalDataset(readFileSync(join(evalRoot, FOUNDATION.dataset), "utf8"), "yaml");
    if (!dataset.ok) return { error: "Eval dataset is invalid.", code: "STUDIO_INVALID_REQUEST" };
    const policy = parseEvalGatePolicy(readFileSync(join(evalRoot, FOUNDATION.policy), "utf8"), "yaml");
    if (!policy.ok) return { error: "Eval gate policy is invalid.", code: "STUDIO_INVALID_REQUEST" };
    const baseline = parseEvalBaseline(readFileSync(join(evalRoot, FOUNDATION.baseline), "utf8"));
    if (!baseline.ok) return { error: "Approved baseline is invalid.", code: "STUDIO_INVALID_REQUEST" };
    const fixtures = loadFixtures(evalRoot);
    const resolver = createStaticEvidenceResolver([...fixtures.entries()]);
    const pins = await verifyDatasetEvidence({ dataset: dataset.value, evidenceResolver: resolver });
    if (!pins.ok) return { error: "Fixture fingerprints do not match the dataset pins.", code: "EVAL_FIXTURE_FINGERPRINT_MISMATCH" };
    const registry = createEvaluatorRegistry(deterministicGraders());
    const run = await runEvalDataset({ dataset: dataset.value, definitions: definitions.value, registry, evidenceResolver: resolver });
    if (!run.ok) return { error: "The evaluation runtime rejected this dataset.", code: run.code };
    const operational = operationalAggregate(dataset.value, fixtures);
    lastSuite = buildEvalSuiteReport({
      dataset: dataset.value,
      definitions: definitions.value,
      run: run.run,
      ...(operational ? { operational } : {}),
    });
    const compared = compareEvalSuites({ baseline: baseline.value, candidate: lastSuite });
    lastComparison = compared.ok ? compared.report : undefined;
    const gate = evaluateEvalGate({ policy: policy.value, baseline: baseline.value, candidate: lastSuite });
    lastGate = gate.ok ? gate.decision : undefined;
    lastError = undefined;
    return projectSuite({
      suite: lastSuite,
      comparison: lastComparison,
      gate: lastGate,
      baseline: baseline.value,
      datasetName: dataset.value.name,
      executed: true,
    });
  } catch (error) {
    lastError = error instanceof Error ? error.message : "Evaluation failed.";
    return { error: "Offline evaluation failed without changing Runtime state.", code: "STUDIO_OPERATION_FAILED" };
  }
}
