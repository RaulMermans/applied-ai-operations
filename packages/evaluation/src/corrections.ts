import { z } from "zod";
import { JsonObjectSchema, JsonValueSchema, RunIdSchema, canonicalJsonStringify, entityVersionSchema, identifierSchema, type EvalDataset, type EvalDefinition, type JsonObject, type JsonValue } from "@aao/contracts";
import { evidenceFingerprint, type EvalEvidenceBundle } from "./evidence.js";
import { plainText, readProposalField, type CorrectionConfig, type CorrectionFieldRule } from "./graders/correction-regression.js";

const hex64 = z.string().regex(/^[a-f0-9]{64}$/);

/** One human correction, redacted, as `aao-corrections export` writes it (ADR-053). A person reviews it before it becomes a regression case. */
export const CorrectionCaseSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("aao.correction"),
  caseId: z.string().regex(/^correction\.[a-f0-9]{24}$/),
  workflowId: identifierSchema,
  workflowVersion: entityVersionSchema,
  decision: z.enum(["edited", "rejected"]),
  /** What the Run was started with. */
  input: JsonValueSchema,
  /** The files the reviewer saw. `sha256` is that of the file in the Run, before redaction. */
  artifacts: z.array(z.object({ name: z.string().max(80), sha256: hex64, content: z.string().max(65_536) }).strict()).max(8),
  proposedPayload: JsonObjectSchema,
  approvedPayload: JsonObjectSchema.nullable(),
  /** The fields a reviewer could decide on. */
  fields: z.array(z.object({ path: z.string().max(128), type: z.enum(["choice", "string_list", "text"]) }).strict()).max(16),
  changes: z.array(z.object({ path: z.string().max(128), proposed: JsonValueSchema, approved: JsonValueSchema }).strict()).max(16),
  reason: z.string().max(4_096).nullable(),
  /** The entry in the Audit chain that proves the decision. */
  audit: z.object({ streamId: z.string().max(256), sequence: z.number().int().nonnegative(), eventHash: hex64, decisionDigest: hex64 }).strict(),
  /** How many values were replaced, by kind. */
  redactions: z.record(z.string(), z.number().int().positive()),
}).strict().refine((value) => (value.decision === "edited") === (value.approvedPayload !== null), "only an edited decision has an approved payload");
export type CorrectionCase = z.infer<typeof CorrectionCaseSchema>;

export class CorrectionError extends Error {
  constructor(readonly code: "CORRECTION_INVALID" | "CORRECTION_NOTHING_TO_COMPARE" | "CORRECTION_PHRASE_NOT_APPROVED") { super(code); this.name = "CorrectionError"; }
}

const graderRef = { id: "aao.correction-regression", version: "1.0.0" } as const;

function configOf(correction: CorrectionCase, requiredPhrases: readonly string[]): CorrectionConfig {
  const { proposedPayload: proposed, approvedPayload: approved, fields } = correction;
  if (approved === null) {
    const paths = fields.length > 0 ? fields.map((field) => field.path) : ["arguments"];
    return { decision: "rejected", refused: paths.map((path) => ({ path, value: readProposalField(proposed, path) as JsonValue })) };
  }
  const changed = new Set(correction.changes.map((change) => change.path));
  // An approved value counts even where the reviewer kept it. A text counts only where the reviewer wrote a new one.
  const rules = fields.flatMap(({ path, type }): CorrectionFieldRule[] => {
    const value = readProposalField(approved, path) as JsonValue;
    if (type === "choice") return [{ path, rule: "equals", value }];
    if (type === "string_list") return [{ path, rule: "same_entries", values: value as string[] }];
    const refused = readProposalField(proposed, path) as string;
    return changed.has(path) && plainText(refused) !== plainText(value as string) ? [{ path, rule: "text", refused, requiredPhrases: [] }] : [];
  });
  if (!rules.some((rule) => changed.has(rule.path))) throw new CorrectionError("CORRECTION_NOTHING_TO_COMPARE");
  for (const phrase of requiredPhrases) {
    const target = rules.find((rule) => rule.rule === "text" && plainText(phrase) !== "" && plainText(readProposalField(approved, rule.path) as string).includes(plainText(phrase)));
    if (target?.rule !== "text") throw new CorrectionError("CORRECTION_PHRASE_NOT_APPROVED");
    target.requiredPhrases.push(phrase);
  }
  return { decision: "edited", fields: rules };
}

/** What the grader reads of a Run: its identity and its proposal. */
export function proposalEvidence(run: { runId: string; workflowId: string; workflowVersion: string; status: string }, proposal: unknown): EvalEvidenceBundle {
  const runId = RunIdSchema.parse(run.runId);
  return {
    origin: "recorded",
    runId,
    execution: { run: { ...run, runId } as never, state: { runId, revision: 0, values: (proposal === undefined ? {} : { proposal }) as JsonObject }, nodeStatusesById: {}, step: 0, history: [] },
  };
}

export interface CorrectionEvaluation {
  readonly definition: EvalDefinition;
  readonly cases: EvalDataset["cases"];
  readonly fixtures: Readonly<Record<string, EvalEvidenceBundle>>;
}

/**
 * The regression case of a correction, in the canonical Eval formats. The
 * refused draft must fail. For an edit, the approved payload must pass.
 */
export function correctionEvaluation(source: unknown, options: { requiredPhrases?: readonly string[] } = {}): CorrectionEvaluation {
  const parsed = CorrectionCaseSchema.safeParse(source);
  if (!parsed.success) throw new CorrectionError("CORRECTION_INVALID");
  const correction = parsed.data;
  const config = configOf(correction, options.requiredPhrases ?? []);
  const { caseId, workflowId, workflowVersion } = correction;
  const evalRef = { id: caseId, version: "1.0.0" };
  const definition: EvalDefinition = {
    schemaVersion: 2, ...evalRef,
    name: `${workflowId}: ${correction.decision === "edited" ? "a reviewer corrected this proposal" : "a reviewer refused this proposal"}`,
    categories: ["regression", "output_quality"], supportedModes: ["OFFLINE", "RUNTIME"], targetType: "state", graderRef, config: config as unknown as JsonObject,
  };
  const bundle = (part: string, payload: unknown) => proposalEvidence({ runId: `${caseId}.${part}`, workflowId, workflowVersion, status: "WAITING_FOR_APPROVAL" }, payload);
  const codes = new Set<string>();
  if (config.decision === "rejected") codes.add("CORRECTION_REFUSED_PROPOSAL_REPEATED");
  else for (const field of config.fields) {
    const before = readProposalField(correction.proposedPayload, field.path);
    if (field.rule === "text") {
      codes.add("CORRECTION_REFUSED_TEXT_REPEATED");
      if (field.requiredPhrases.some((phrase) => !plainText(before as string).includes(plainText(phrase)))) codes.add("CORRECTION_PHRASE_MISSING");
    } else if (field.rule === "equals" ? canonicalJsonStringify(before as JsonValue) !== canonicalJsonStringify(field.value) : [...new Set(before as string[])].sort().join("\n") !== [...new Set(field.values)].sort().join("\n")) codes.add("CORRECTION_NOT_FOLLOWED");
  }
  const parts = [
    { part: "draft", payload: correction.proposedPayload, expected: { status: "failed" as const, reasonCodes: [...codes].sort() } },
    ...(correction.approvedPayload === null ? [] : [{ part: "corrected", payload: correction.approvedPayload, expected: { status: "passed" as const } }]),
  ].map((item) => ({ ...item, name: `${caseId}.${item.part}`, evidence: bundle(item.part, item.payload) }));
  return {
    definition,
    cases: parts.map(({ name, evidence, expected, part }) => ({ id: name, evalRef, mode: "OFFLINE" as const, evidenceRef: `fixture://${name}`, evidenceFingerprint: evidenceFingerprint(evidence), expected, tags: ["correction", part] })),
    fixtures: Object.fromEntries(parts.map(({ name, evidence }) => [name, evidence])),
  };
}
