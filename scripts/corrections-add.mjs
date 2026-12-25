#!/usr/bin/env node
// Adds reviewed correction cases to the regression suite (ADR-053).
//
//   pnpm corrections:add <case.json> [--require "phrase"]...
//
// It writes to evals/ in the working tree and nowhere else. The change is a
// normal commit that a person reviews. It never replaces or removes a case,
// and it writes nothing unless every case, old and new, gives the verdict it
// states: the refused draft fails and the approved payload passes.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  buildEvalSuiteReport, correctionEvaluation, createEvaluatorRegistry, createStaticEvidenceResolver, deterministicGraders, evalBaselineFingerprint,
  evaluateEvalGate, parseEvalDataset, parseEvalDefinitions, parseEvalGatePolicy, proposeEvalBaseline, runEvalDataset, verifyDatasetEvidence,
} from "../packages/evaluation/dist/index.js";
import { aggregateRunMetrics } from "../packages/observability/dist/index.js";

const ID = "aao.corrections";
const files = {
  definitions: "evals/definitions/corrections.v1.json", dataset: "evals/datasets/corrections.v1.json",
  policy: "evals/gates/corrections-ci.v1.json", baseline: "evals/baselines/corrections.v1.json",
};
const FIXTURES = "evals/fixtures/corrections";
const SOURCES = "evals/corrections";

export async function addCorrections(root, sources, requiredPhrases = []) {
  const read = (file) => existsSync(join(root, file)) ? JSON.parse(readFileSync(join(root, file), "utf8")) : undefined;
  const definitions = read(files.definitions)?.definitions ?? [];
  const before = read(files.dataset);
  const cases = [...before?.cases ?? []];
  const fixtures = new Map(!before ? [] : readdirSync(join(root, FIXTURES)).filter((file) => file.endsWith(".json")).map((file) => [file.slice(0, -5), read(join(FIXTURES, file))]));
  const added = [];
  for (const source of sources) {
    const evaluation = correctionEvaluation(source, { requiredPhrases });
    if (definitions.some((item) => item.id === evaluation.definition.id)) throw new Error(`${evaluation.definition.id} is already in the suite.`);
    definitions.push(evaluation.definition);
    cases.push(...evaluation.cases);
    for (const [name, bundle] of Object.entries(evaluation.fixtures)) fixtures.set(name, bundle);
    added.push(source);
  }

  // Any change of the cases is a new version of the dataset, the baseline, and the policy.
  const version = before ? before.version.replace(/^(\d+)\.(\d+)\.\d+$/, (_, major, minor) => `${major}.${Number(minor) + 1}.0`) : "1.0.0";
  const parsedDefinitions = parseEvalDefinitions(JSON.stringify({ definitions }), "json");
  const parsedDataset = parseEvalDataset(JSON.stringify({ schemaVersion: 2, id: ID, version, name: "Human corrections", description: "Proposals that a reviewer corrected or refused. The refused draft must fail, and the approved payload must pass.", cases }), "json");
  if (!parsedDefinitions.ok || !parsedDataset.ok) throw new Error(`The suite would not be valid: ${JSON.stringify((parsedDefinitions.ok ? parsedDataset : parsedDefinitions).issues)}`);
  const dataset = parsedDataset.value;
  const evidenceResolver = createStaticEvidenceResolver([...fixtures].map(([name, bundle]) => [`fixture://${name}`, bundle]));
  if (!(await verifyDatasetEvidence({ dataset, evidenceResolver })).ok) throw new Error("A committed fixture no longer matches its pin.");
  const run = await runEvalDataset({ dataset, definitions: parsedDefinitions.value, registry: createEvaluatorRegistry(deterministicGraders()), evidenceResolver });
  if (!run.ok) throw new Error(`The suite cannot run: ${run.code}`);
  const metrics = aggregateRunMetrics({ runs: [] });
  const suite = buildEvalSuiteReport({ dataset, definitions: parsedDefinitions.value, run: run.run, operational: metrics.metrics });
  const wrong = suite.cases.filter((item) => item.expectation !== "MATCHED").map((item) => item.caseId);
  if (wrong.length > 0) throw new Error(`These cases do not give the verdict they state: ${wrong.join(", ")}`);

  const baseline = proposeEvalBaseline({ suite, id: "corrections", version, description: `Accepted evaluation state of ${ID}@${version}.` });
  const policy = {
    schemaVersion: 1, id: "corrections-ci", version, name: "Human corrections gate",
    description: "No proposal that a reviewer refused may pass again, and no case may disappear.",
    datasetRef: { id: ID, version }, baselineRef: { id: "corrections", version, fingerprint: evalBaselineFingerprint(baseline) },
    hardFail: { requireAllCasesPresent: true, requireExpectationMatchRate: 1, maxRegressions: 0, criticalCategories: ["approval", "authorization", "safety", "trace_contract", "regression"] },
    warnings: [],
  };
  const parsedPolicy = parseEvalGatePolicy(JSON.stringify(policy), "json");
  if (!parsedPolicy.ok) throw new Error(`The policy would not be valid: ${JSON.stringify(parsedPolicy.issues)}`);
  const gate = evaluateEvalGate({ policy: parsedPolicy.value, baseline, candidate: suite });
  if (!gate.ok || !gate.decision.passed) throw new Error(`The gate would not pass: ${JSON.stringify(gate.ok ? gate.decision : gate.error)}`);

  const write = (file, value) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), `${JSON.stringify(value, null, 2)}\n`); };
  for (const [name, bundle] of fixtures) write(join(FIXTURES, `${name}.json`), bundle);
  for (const source of added) write(join(SOURCES, `${source.caseId}.json`), source);
  write(files.definitions, { definitions });
  write(files.dataset, dataset);
  write(files.baseline, baseline);
  write(files.policy, policy);
  return { version, added: added.map((source) => source.caseId), cases: cases.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { require: { type: "string", multiple: true, default: [] } } });
    if (positionals.length === 0) throw new Error('Usage: pnpm corrections:add <case.json>... [--require "phrase"]');
    if (positionals.length > 1 && values.require.length > 0) throw new Error("--require belongs to one case. Add that case alone.");
    const base = process.env.INIT_CWD ?? process.cwd();
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const result = await addCorrections(root, positionals.map((file) => JSON.parse(readFileSync(resolve(base, file), "utf8"))), values.require);
    process.stdout.write(`Added ${result.added.join(", ")}. The suite is now version ${result.version} with ${result.cases} cases.\nRead the change, then commit it. pnpm check runs the gate.\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? `${error.message}${error.code ? ` (${error.code})` : ""}` : "failed"}\n`);
    process.exitCode = 1;
  }
}
