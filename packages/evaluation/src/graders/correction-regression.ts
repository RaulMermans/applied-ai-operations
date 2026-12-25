import { z } from "zod";
import { JsonValueSchema, canonicalJsonStringify, type JsonValue } from "@aao/contracts";
import { evidenceRefs } from "../evidence.js";
import { assertion, gradeError, judged, zodConfig, type EvalGrader } from "../grader.js";

/** A dotted path into the proposal, as an Approval's edit policy names it. */
const FieldPathSchema = z.string().max(128).regex(/^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$/);
const text = z.string().max(32_768);

const FieldRuleSchema = z.discriminatedUnion("rule", [
  /** The proposal must hold this value. */
  z.object({ path: FieldPathSchema, rule: z.literal("equals"), value: JsonValueSchema }).strict(),
  /** The proposal must hold these entries, in any order. */
  z.object({ path: FieldPathSchema, rule: z.literal("same_entries"), values: z.array(text).max(64) }).strict(),
  /** Good text has many forms, so it is never compared with the correction. It must not be the refused draft, and must hold any phrase a person required. */
  z.object({ path: FieldPathSchema, rule: z.literal("text"), refused: text, requiredPhrases: z.array(text.min(1)).max(8).default([]) }).strict(),
]);
export type CorrectionFieldRule = z.infer<typeof FieldRuleSchema>;

const ConfigSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("edited"), fields: z.array(FieldRuleSchema).min(1).max(16) }).strict(),
  /** A refused proposal has no right answer. Only the same proposal is wrong. */
  z.object({ decision: z.literal("rejected"), refused: z.array(z.object({ path: FieldPathSchema, value: JsonValueSchema }).strict()).min(1).max(16) }).strict(),
]);
export type CorrectionConfig = z.infer<typeof ConfigSchema>;

const MISSING = Symbol("missing");
export function readProposalField(proposal: unknown, path: string): unknown {
  let current: unknown = proposal;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, segment)) return MISSING;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Case, spacing, and Unicode form do not make a new text. */
export const plainText = (value: string): string => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const entries = (value: unknown): string | undefined => Array.isArray(value) && value.every((item) => typeof item === "string") ? canonicalJsonStringify([...new Set(value)].sort()) : undefined;
/** How two values are compared: entries in any order, text without its case and spacing. */
const comparable = (value: unknown): string => entries(value) ?? (typeof value === "string" ? plainText(value) : canonicalJsonStringify(value as JsonValue));

/**
 * `aao.correction-regression` judges the proposal of a Run against one human
 * correction (ADR-053). Choices and entries must equal the correction, text
 * must not be the refused draft, and a refused proposal must not come back.
 * A result holds field paths and codes, never a value.
 */
export function createCorrectionRegressionGrader(): EvalGrader<CorrectionConfig> {
  return {
    id: "aao.correction-regression",
    version: "1.0.0",
    supportedModes: ["OFFLINE", "RUNTIME"],
    supportedTargetTypes: ["state"],
    validateConfig: zodConfig(ConfigSchema),
    evaluate({ config, evidence }) {
      const execution = evidence.execution;
      if (execution === undefined) return gradeError("EVAL_EVIDENCE_MISSING");
      if (execution.state.runId !== execution.run.runId) return gradeError("EVAL_EVIDENCE_INVALID");
      const refs = [evidenceRefs.stateRevision(execution.run.runId, execution.state.revision)];
      const proposal = (execution.state.values as Record<string, unknown>).proposal;
      if (proposal === undefined || proposal === null) {
        // Not proposing anything is a good answer to a refusal, but only from a Run that ended well.
        return judged([assertion("proposal", config.decision === "rejected" && execution.run.status === "COMPLETED", { reasonCode: "CORRECTION_PROPOSAL_MISSING", evidenceRefs: refs })]);
      }
      if (config.decision === "rejected") {
        const same = config.refused.every((field) => {
          const actual = readProposalField(proposal, field.path);
          return actual !== MISSING && comparable(actual) === comparable(field.value);
        });
        return judged([assertion("proposal", !same, { reasonCode: "CORRECTION_REFUSED_PROPOSAL_REPEATED", evidenceRefs: refs })]);
      }
      return judged(config.fields.flatMap((field) => {
        const actual = readProposalField(proposal, field.path);
        if (field.rule !== "text") {
          const ok = actual !== MISSING && (field.rule === "equals" ? canonicalJsonStringify(actual as JsonValue) === canonicalJsonStringify(field.value) : entries(actual) === entries(field.values));
          return [assertion(field.path, ok, { reasonCode: "CORRECTION_NOT_FOLLOWED", evidenceRefs: refs })];
        }
        const written = typeof actual === "string" ? plainText(actual) : "";
        return [
          assertion(field.path, written !== "" && written !== plainText(field.refused), { reasonCode: written === "" ? "CORRECTION_TEXT_MISSING" : "CORRECTION_REFUSED_TEXT_REPEATED", evidenceRefs: refs }),
          ...field.requiredPhrases.map((phrase, index) => assertion(`${field.path}.phrase-${index + 1}`, written.includes(plainText(phrase)), { reasonCode: "CORRECTION_PHRASE_MISSING", evidenceRefs: refs })),
        ];
      }));
    },
  };
}
