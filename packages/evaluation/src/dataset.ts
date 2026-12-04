import { parseDocument } from "yaml";
import { z } from "zod";
import {
  EvalDatasetRunSchema,
  EvalDatasetSchema,
  EvalDefinitionSchema,
  EvalEvidenceRefSchema,
  findForbiddenEvalCodeKeys,
  isJsonSafe,
  type EvalCase,
  type EvalDataset,
  type EvalDatasetRun,
  type EvalDefinition,
  type EvalResult,
} from "@aao/contracts";
import { caseExpectationVerdict } from "./analytics/expectation.js";
import { evidenceFingerprint, type EvalEvidenceBundle } from "./evidence.js";
import type { EvaluatorRegistry } from "./registry.js";
import { evaluate, failedEvaluation } from "./runner.js";

/** Bound on one dataset or definitions source file. */
export const MAX_EVAL_SOURCE_BYTES = 1024 * 1024;
export const MAX_EVAL_DEFINITIONS = 200;

export type EvalSourceFormat = "yaml" | "json";
export interface EvalSourceIssue {
  path: string;
  message: string;
}
export type EvalSourceResult<T> = { ok: true; value: T } | { ok: false; code: "EVAL_DATASET_INVALID" | "EVAL_INVALID_DEFINITION"; issues: EvalSourceIssue[] };

/** Inert data only: JSON, or YAML with the safe core schema, strict, unique keys, bounded size. No code fields at any depth. */
function parseSource(source: string, format: EvalSourceFormat): { ok: true; value: unknown } | { ok: false; issues: EvalSourceIssue[] } {
  if (new TextEncoder().encode(source).length > MAX_EVAL_SOURCE_BYTES) return { ok: false, issues: [{ path: "$", message: `source exceeds ${MAX_EVAL_SOURCE_BYTES} bytes` }] };
  let value: unknown;
  try {
    if (format === "json") value = JSON.parse(source);
    else {
      // Unknown tags (e.g. `!!js/function`) are rejected outright, not degraded to strings.
      const document = parseDocument(source, { schema: "core", strict: true, uniqueKeys: true, logLevel: "silent" });
      if (document.errors.length > 0 || document.warnings.length > 0) throw new Error("invalid YAML");
      value = document.toJS({ maxAliasCount: 100 });
    }
  } catch {
    return { ok: false, issues: [{ path: "$", message: `invalid ${format.toUpperCase()} source` }] };
  }
  if (!isJsonSafe(value)) return { ok: false, issues: [{ path: "$", message: "source is not bounded JSON-safe data" }] };
  const forbidden = findForbiddenEvalCodeKeys(value);
  if (forbidden.length > 0) return { ok: false, issues: forbidden.slice(0, 16).map((path) => ({ path, message: "code-bearing fields are not allowed in Eval data" })) };
  return { ok: true, value };
}

const zodIssues = (error: z.ZodError): EvalSourceIssue[] => error.issues.slice(0, 32).map((issue) => ({ path: ["$", ...issue.path.map(String)].join("."), message: issue.message }));

/** A superseded dataset schema is refused with an explicit migration message — never reinterpreted. */
function supersededSchema(value: unknown): EvalSourceIssue[] {
  const version = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).schemaVersion : undefined;
  return version === 1 ? [{ path: "$.schemaVersion", message: "EvalDataset schema version 1 is superseded by version 2 (pinned OFFLINE evidence fingerprints, required exact expectations); migrate the dataset explicitly" }] : [];
}

/** Parse a version-controlled `EvalDataset` (schema version 2) from YAML or JSON. */
export function parseEvalDataset(source: string, format: EvalSourceFormat): EvalSourceResult<EvalDataset> {
  const raw = parseSource(source, format);
  if (!raw.ok) return { ok: false, code: "EVAL_DATASET_INVALID", issues: raw.issues };
  const superseded = supersededSchema(raw.value);
  if (superseded.length > 0) return { ok: false, code: "EVAL_DATASET_INVALID", issues: superseded };
  const parsed = EvalDatasetSchema.safeParse(raw.value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, code: "EVAL_DATASET_INVALID", issues: zodIssues(parsed.error) };
}

/** A definitions file: `{ definitions: EvalDefinition[] }`, unique by exact id + version. */
export const EvalDefinitionFileSchema = z
  .object({ definitions: z.array(EvalDefinitionSchema).min(1).max(MAX_EVAL_DEFINITIONS) })
  .strict()
  .refine((file) => new Set(file.definitions.map((definition) => `${definition.id}@${definition.version}`)).size === file.definitions.length, "definitions must be unique by id and version");

export function parseEvalDefinitions(source: string, format: EvalSourceFormat): EvalSourceResult<EvalDefinition[]> {
  const raw = parseSource(source, format);
  if (!raw.ok) return { ok: false, code: "EVAL_INVALID_DEFINITION", issues: raw.issues };
  const parsed = EvalDefinitionFileSchema.safeParse(raw.value);
  return parsed.success ? { ok: true, value: parsed.data.definitions } : { ok: false, code: "EVAL_INVALID_DEFINITION", issues: zodIssues(parsed.error) };
}

/**
 * Dataset validation before any evaluation runs: schema (unique case ids,
 * no duplicate cases, bounded size, valid evidence refs), every case's
 * `evalRef` resolves to exactly one supplied definition, and the case mode
 * is one the definition supports.
 */
export function validateEvalDataset(params: { dataset: unknown; definitions: readonly unknown[] }): { ok: true; dataset: EvalDataset; definitions: Map<string, EvalDefinition> } | { ok: false; code: "EVAL_DATASET_INVALID"; issues: EvalSourceIssue[] } {
  const issues: EvalSourceIssue[] = [];
  const forbidden = findForbiddenEvalCodeKeys(params.dataset);
  if (forbidden.length > 0) return { ok: false, code: "EVAL_DATASET_INVALID", issues: forbidden.slice(0, 16).map((path) => ({ path, message: "code-bearing fields are not allowed in Eval data" })) };
  const superseded = supersededSchema(params.dataset);
  if (superseded.length > 0) return { ok: false, code: "EVAL_DATASET_INVALID", issues: superseded };
  const dataset = EvalDatasetSchema.safeParse(params.dataset);
  if (!dataset.success) return { ok: false, code: "EVAL_DATASET_INVALID", issues: zodIssues(dataset.error) };
  const file = EvalDefinitionFileSchema.safeParse({ definitions: params.definitions });
  if (!file.success) return { ok: false, code: "EVAL_DATASET_INVALID", issues: zodIssues(file.error).map((issue) => ({ ...issue, path: issue.path.replace(/^\$/, "$definitions") })) };
  const definitions = new Map(file.data.definitions.map((definition) => [`${definition.id}@${definition.version}`, definition]));
  dataset.data.cases.forEach((evalCase, index) => {
    const definition = definitions.get(`${evalCase.evalRef.id}@${evalCase.evalRef.version}`);
    if (!definition) issues.push({ path: `$.cases.${index}.evalRef`, message: `unknown Eval definition ${evalCase.evalRef.id}@${evalCase.evalRef.version}` });
    else if (!definition.supportedModes.includes(evalCase.mode)) issues.push({ path: `$.cases.${index}.mode`, message: `${evalCase.mode} is not supported by ${definition.id}@${definition.version}` });
  });
  return issues.length > 0 ? { ok: false, code: "EVAL_DATASET_INVALID", issues } : { ok: true, dataset: dataset.data, definitions };
}

/**
 * Injected host mapping from an opaque evidence reference to evidence. The
 * Evaluation Runtime never touches the filesystem, fetches URIs, or uses
 * the network; a host decides what `fixture://…` or `trace://…` means.
 * Returning `undefined` means "no such evidence".
 */
export interface EvidenceResolver {
  resolve(evidenceRef: string): EvalEvidenceBundle | undefined | Promise<EvalEvidenceBundle | undefined>;
}

/** An in-memory resolver over explicit host-supplied entries (exact reference match). */
export function createStaticEvidenceResolver(entries: Iterable<readonly [string, EvalEvidenceBundle]>): EvidenceResolver {
  const map = new Map<string, EvalEvidenceBundle>();
  for (const [reference, bundle] of entries) {
    if (!EvalEvidenceRefSchema.safeParse(reference).success) throw new Error("invalid evidence reference");
    map.set(reference, bundle);
  }
  return Object.freeze({ resolve: (reference: string) => map.get(reference) });
}

export type RunEvalDatasetResult = { ok: true; run: EvalDatasetRun } | { ok: false; code: "EVAL_DATASET_INVALID"; issues: EvalSourceIssue[] };

/** Pinned-fingerprint check for one OFFLINE case: the resolved evidence must be byte-for-byte (canonically) what the dataset was written against. */
function pinnedFingerprintMatches(evalCase: EvalCase, evidence: EvalEvidenceBundle): { ok: true } | { ok: false; actual: string } {
  if (evalCase.evidenceFingerprint === undefined) return { ok: true };
  let actual: string;
  try {
    actual = evidenceFingerprint(evidence);
  } catch {
    return { ok: false, actual: "unfingerprintable" };
  }
  return actual === evalCase.evidenceFingerprint ? { ok: true } : { ok: false, actual };
}

export interface EvidencePinMismatch {
  caseId: string;
  evidenceRef: string;
  expectedFingerprint: string;
  /** The fingerprint of the evidence actually resolved, or null when none resolved. Printed for a deliberate, reviewed re-pin; never written back. */
  actualFingerprint: string | null;
}

/**
 * Preflight for reproducible OFFLINE assets: resolve every pinned case's
 * evidence and compare its canonical fingerprint with the dataset pin. It
 * evaluates nothing and rewrites nothing; a mismatch means a fixture
 * changed without a deliberate dataset change.
 */
export async function verifyDatasetEvidence(params: { dataset: EvalDataset; evidenceResolver: EvidenceResolver }): Promise<{ ok: true; verified: number } | { ok: false; code: "EVAL_FIXTURE_FINGERPRINT_MISMATCH"; mismatches: EvidencePinMismatch[] }> {
  const mismatches: EvidencePinMismatch[] = [];
  let verified = 0;
  for (const evalCase of params.dataset.cases) {
    if (evalCase.evidenceFingerprint === undefined) continue;
    let evidence: EvalEvidenceBundle | undefined;
    try {
      evidence = await params.evidenceResolver.resolve(evalCase.evidenceRef);
    } catch {
      evidence = undefined;
    }
    const check = evidence === undefined ? { ok: false as const, actual: null } : pinnedFingerprintMatches(evalCase, evidence);
    if (check.ok) verified += 1;
    else mismatches.push({ caseId: evalCase.id, evidenceRef: evalCase.evidenceRef, expectedFingerprint: evalCase.evidenceFingerprint, actualFingerprint: check.actual });
  }
  return mismatches.length > 0 ? { ok: false, code: "EVAL_FIXTURE_FINGERPRINT_MISMATCH", mismatches } : { ok: true, verified };
}

/**
 * Run one dataset, sequentially and deterministically, in dataset case
 * order. Each case is isolated: an unresolvable or throwing evidence lookup,
 * a pinned-fingerprint mismatch, a grader defect, or a judge failure
 * becomes that case's `error` result, and every other case still produces
 * its own result. No case is skipped. A fingerprint mismatch
 * (`EVAL_FIXTURE_FINGERPRINT_MISMATCH`) reaches no grader. Returns
 * serializable results only; nothing is stored.
 */
export async function runEvalDataset(params: { dataset: unknown; definitions: readonly unknown[]; registry: EvaluatorRegistry; evidenceResolver: EvidenceResolver }): Promise<RunEvalDatasetResult> {
  const validation = validateEvalDataset({ dataset: params.dataset, definitions: params.definitions });
  if (!validation.ok) return validation;
  const { dataset, definitions } = validation;
  const datasetRef = { id: dataset.id, version: dataset.version };
  const cases: EvalDatasetRun["cases"] = [];

  for (const evalCase of dataset.cases) {
    const definition = definitions.get(`${evalCase.evalRef.id}@${evalCase.evalRef.version}`)!;
    const caseContext = { definition, mode: evalCase.mode, datasetRef, caseId: evalCase.id, source: evalCase.evidenceRef };
    let result: EvalResult;
    let evidence: EvalEvidenceBundle | undefined;
    let resolved = true;
    try {
      evidence = await params.evidenceResolver.resolve(evalCase.evidenceRef);
    } catch {
      resolved = false;
    }
    if (!resolved) result = failedEvaluation({ ...caseContext, code: "EVAL_CASE_ERROR" });
    else if (evidence === undefined) result = failedEvaluation({ ...caseContext, code: "EVAL_EVIDENCE_MISSING" });
    else if (!pinnedFingerprintMatches(evalCase, evidence).ok) result = failedEvaluation({ ...caseContext, code: "EVAL_FIXTURE_FINGERPRINT_MISMATCH" });
    else {
      try {
        result = await evaluate({ definition, mode: evalCase.mode, evidence: { ...evidence, source: evidence.source ?? evalCase.evidenceRef }, registry: params.registry, datasetRef, caseId: evalCase.id });
      } catch {
        result = failedEvaluation({ ...caseContext, code: "EVAL_CASE_ERROR" });
      }
    }
    cases.push({ caseId: evalCase.id, matchesExpectation: caseExpectationVerdict(evalCase.expected, result) === "MATCHED", result });
  }
  return { ok: true, run: EvalDatasetRunSchema.parse({ schemaVersion: 1, datasetRef, cases }) };
}
