import { z } from "zod";
import type { JsonObject, JsonValue } from "./common.js";

/**
 * The Case Workspace of one Run (ADR-054): the files a reviewer reads before
 * deciding. It lives in the Run's own checkpointed state, never on a file
 * path, so a producer reaches only the Run it is executing. A file is
 * evidence. It grants nothing, and nothing in it can execute.
 */
export const CASE_WORKSPACE_STATE_KEY = "workspace";
export const CASE_WORKSPACE_LIMITS = Object.freeze({ maxArtifacts: 8, maxArtifactBytes: 32 * 1024, maxWorkspaceBytes: 96 * 1024 });

const ARTIFACT_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(md|json)$/;
export type CaseArtifactContentType = "text/markdown" | "application/json";
/** The type follows from the name. Only these two exist, and AAO never renders either as markup. */
export function caseArtifactContentType(name: string): CaseArtifactContentType | undefined {
  const extension = ARTIFACT_NAME.exec(name)?.[1];
  return extension === undefined ? undefined : extension === "md" ? "text/markdown" : "application/json";
}

/** Artifacts stay `unknown` here, so one bad file does not hide the others. `checkCaseArtifact` judges each. */
export const CaseWorkspaceSchema = z.object({ schemaVersion: z.literal(1), runId: z.string(), artifacts: z.record(z.string(), z.unknown()) }).strict();
export const CaseArtifactSchema = z.object({ schemaVersion: z.literal(1), name: z.string(), contentType: z.string(), content: z.string() }).strict();
export type CaseWorkspace = z.infer<typeof CaseWorkspaceSchema>;
export type CaseArtifact = z.infer<typeof CaseArtifactSchema>;

export type CaseWorkspaceRefusal =
  | "WORKSPACE_INVALID"
  | "WORKSPACE_CROSS_RUN_REFUSED"
  | "WORKSPACE_ARTIFACT_NAME_INVALID"
  | "WORKSPACE_ARTIFACT_INVALID"
  | "WORKSPACE_ARTIFACT_MISSING"
  | "WORKSPACE_ARTIFACT_TOO_LARGE"
  | "WORKSPACE_TOO_LARGE";
export type CaseWorkspaceResult<T> = { ok: true; value: T } | { ok: false; code: CaseWorkspaceRefusal };
const refuse = (code: CaseWorkspaceRefusal): { ok: false; code: CaseWorkspaceRefusal } => ({ ok: false, code });
const bytes = (content: string) => new TextEncoder().encode(content).byteLength;

/** The Workspace in `values`, if it is well formed and belongs to `runId`. `undefined` means that the Run has none. */
export function parseCaseWorkspace(values: Readonly<Record<string, unknown>>, runId: string): CaseWorkspaceResult<CaseWorkspace | undefined> {
  const raw = Object.hasOwn(values, CASE_WORKSPACE_STATE_KEY) ? values[CASE_WORKSPACE_STATE_KEY] : undefined;
  if (raw === undefined) return { ok: true, value: undefined };
  const parsed = CaseWorkspaceSchema.safeParse(raw);
  if (!parsed.success) return refuse("WORKSPACE_INVALID");
  return parsed.data.runId === runId ? { ok: true, value: parsed.data } : refuse("WORKSPACE_CROSS_RUN_REFUSED");
}

export function checkCaseArtifact(name: string, raw: unknown): CaseWorkspaceResult<{ content: string; contentType: CaseArtifactContentType; byteSize: number }> {
  const contentType = caseArtifactContentType(name);
  if (contentType === undefined) return refuse("WORKSPACE_ARTIFACT_NAME_INVALID");
  const parsed = CaseArtifactSchema.safeParse(raw);
  if (!parsed.success || parsed.data.name !== name || parsed.data.contentType !== contentType) return refuse("WORKSPACE_ARTIFACT_INVALID");
  const byteSize = bytes(parsed.data.content);
  return byteSize > CASE_WORKSPACE_LIMITS.maxArtifactBytes ? refuse("WORKSPACE_ARTIFACT_TOO_LARGE") : { ok: true, value: { content: parsed.data.content, contentType, byteSize } };
}

/** `runId` comes from the Runtime, never from state the Run could have been given. */
export interface CaseWorkspaceRun { readonly runId: string; readonly values: Readonly<Record<string, JsonValue>> }

export interface CaseWorkspaceDefinition<Name extends string = string> {
  readonly artifacts: readonly Name[];
  read(run: CaseWorkspaceRun, name: Name): CaseWorkspaceResult<string>;
  /** Returns the state patch that adds or replaces the given artifacts. Nothing is written unless every artifact is valid. */
  write(run: CaseWorkspaceRun, contents: Readonly<Partial<Record<Name, string>>>): CaseWorkspaceResult<JsonObject>;
}

/** Declares the closed set of files that one Workflow writes. Throws on a name that no reader would accept. */
export function defineCaseWorkspace<const Name extends string>(definition: { readonly artifacts: readonly Name[] }): CaseWorkspaceDefinition<Name> {
  const artifacts = Object.freeze([...definition.artifacts]);
  if (artifacts.length === 0 || artifacts.length > CASE_WORKSPACE_LIMITS.maxArtifacts) throw new TypeError(`A Case Workspace declares 1 to ${CASE_WORKSPACE_LIMITS.maxArtifacts} artifacts.`);
  for (const name of artifacts) if (caseArtifactContentType(name) === undefined) throw new TypeError("An artifact name has lower-case letters, digits, and hyphens, and ends in .md or .json.");
  const declared = new Set<string>(artifacts);
  if (declared.size !== artifacts.length) throw new TypeError("An artifact name is declared twice.");

  return Object.freeze({
    artifacts,
    read(run: CaseWorkspaceRun, name: Name): CaseWorkspaceResult<string> {
      if (!declared.has(name)) return refuse("WORKSPACE_ARTIFACT_NAME_INVALID");
      const workspace = parseCaseWorkspace(run.values, run.runId);
      if (!workspace.ok) return workspace;
      if (!workspace.value || !Object.hasOwn(workspace.value.artifacts, name)) return refuse("WORKSPACE_ARTIFACT_MISSING");
      const artifact = checkCaseArtifact(name, workspace.value.artifacts[name]);
      return artifact.ok ? { ok: true, value: artifact.value.content } : artifact;
    },
    write(run: CaseWorkspaceRun, contents: Readonly<Partial<Record<Name, string>>>): CaseWorkspaceResult<JsonObject> {
      const workspace = parseCaseWorkspace(run.values, run.runId);
      if (!workspace.ok) return workspace;
      const next: Record<string, unknown> = { ...workspace.value?.artifacts };
      for (const [name, content] of Object.entries(contents)) {
        if (!declared.has(name)) return refuse("WORKSPACE_ARTIFACT_NAME_INVALID");
        next[name] = { schemaVersion: 1, name, contentType: caseArtifactContentType(name), content };
      }
      let total = 0;
      for (const [name, artifact] of Object.entries(next)) {
        const checked = checkCaseArtifact(name, artifact);
        if (!checked.ok) return checked;
        total += checked.value.byteSize;
      }
      if (total > CASE_WORKSPACE_LIMITS.maxWorkspaceBytes) return refuse("WORKSPACE_TOO_LARGE");
      return { ok: true, value: { [CASE_WORKSPACE_STATE_KEY]: { schemaVersion: 1, runId: run.runId, artifacts: next } } as JsonObject };
    },
  });
}
