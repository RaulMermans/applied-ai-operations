import type { JsonObject, JsonValue } from "@aao/framework";

/**
 * The Case Workspace of one Run. It lives in that Run's own checkpointed
 * state, never on a file path, so a producer can only reach the Run it is
 * executing. An artifact is evidence for the reviewer. It grants nothing:
 * only the approved `proposal` can reach the CRM.
 */
export const WORKSPACE_STATE_KEY = "workspace";
export const WORKSPACE_ARTIFACTS = Object.freeze({
  "brief.md": "text/markdown",
  "findings.json": "application/json",
  "proposed-crm-update.json": "application/json",
} as const);
export type WorkspaceArtifactName = keyof typeof WORKSPACE_ARTIFACTS;
export const WORKSPACE_LIMITS = Object.freeze({ maxArtifactBytes: 32 * 1024, maxWorkspaceBytes: 96 * 1024 });

/** `runId` comes from the Runtime, never from state the Run could have been given. */
export interface CaseState { readonly runId: string; readonly values: Readonly<Record<string, JsonValue>> }

export type WorkspaceResult<T> = { ok: true; value: T } | { ok: false; code: string };
const refuse = (code: string): { ok: false; code: string } => ({ ok: false, code });
const bytes = (content: string) => new TextEncoder().encode(content).byteLength;
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isName = (name: string): name is WorkspaceArtifactName => Object.hasOwn(WORKSPACE_ARTIFACTS, name);

function artifactsOf(state: CaseState): WorkspaceResult<Record<string, JsonValue>> {
  const workspace: unknown = state.values[WORKSPACE_STATE_KEY];
  if (workspace === undefined) return { ok: true, value: {} };
  if (!isObject(workspace) || workspace.schemaVersion !== 1 || !isObject(workspace.artifacts)) return refuse("WORKSPACE_INVALID");
  if (workspace.runId !== state.runId) return refuse("WORKSPACE_CROSS_RUN_REFUSED");
  return { ok: true, value: workspace.artifacts as Record<string, JsonValue> };
}

export function readArtifact(state: CaseState, name: string): WorkspaceResult<string> {
  if (!isName(name)) return refuse("WORKSPACE_ARTIFACT_NAME_INVALID");
  const artifacts = artifactsOf(state);
  if (!artifacts.ok) return artifacts;
  const artifact: unknown = Object.hasOwn(artifacts.value, name) ? artifacts.value[name] : undefined;
  if (!isObject(artifact) || typeof artifact.content !== "string") return refuse("WORKSPACE_ARTIFACT_MISSING");
  return { ok: true, value: artifact.content };
}

/** Returns the state patch that adds or replaces the given artifacts. Nothing is written unless every artifact is valid. */
export function writeArtifacts(state: CaseState, contents: Readonly<Record<string, string>>): WorkspaceResult<JsonObject> {
  const current = artifactsOf(state);
  if (!current.ok) return current;
  const artifacts: Record<string, JsonValue> = { ...current.value };
  for (const [name, content] of Object.entries(contents)) {
    if (!isName(name)) return refuse("WORKSPACE_ARTIFACT_NAME_INVALID");
    if (bytes(content) > WORKSPACE_LIMITS.maxArtifactBytes) return refuse("WORKSPACE_ARTIFACT_TOO_LARGE");
    artifacts[name] = { schemaVersion: 1, name, contentType: WORKSPACE_ARTIFACTS[name], content };
  }
  const total = Object.values(artifacts).reduce<number>((sum, item) => sum + bytes(String((item as JsonObject).content)), 0);
  if (total > WORKSPACE_LIMITS.maxWorkspaceBytes) return refuse("WORKSPACE_TOO_LARGE");
  return { ok: true, value: { [WORKSPACE_STATE_KEY]: { schemaVersion: 1, runId: state.runId, artifacts } } };
}
