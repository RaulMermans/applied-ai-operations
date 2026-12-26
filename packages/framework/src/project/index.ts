/** Versioned, inert AAO project metadata. Reading this module never imports host code. */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { isJsonSafe } from "@aao/contracts";
import { compileWorkflowSource, type WorkflowDiagnostic } from "@aao/workflow-dsl";
import { z } from "zod";
import { fingerprintCompiledPlan } from "../plan-fingerprint.js";

const id = z.string().regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/).max(80);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const path = z.string().min(1).max(240).refine((value) => !isAbsolute(value) && /^[A-Za-z0-9._/-]+$/.test(value) && !value.split("/").some((part) => part === "" || part === "." || part === "..") && !/^[a-z]+:/i.test(value), "expected a safe project-relative path");
const registration = z.object({ id, version, source: path }).strict();
export const ProjectManifestSchema = z.object({
  schemaVersion: z.literal(1),
  id,
  displayName: z.string().min(1).max(120),
  framework: z.object({ package: z.literal("@aao/framework"), version: z.string().regex(/^\d+\.\d+\.\d+(?:-(?:alpha|rc)\.\d+)?$/) }).strict(),
  host: z.object({ entry: path, reviewEntry: path.optional() }).strict(),
  workflows: z.array(registration).min(1).max(100),
  requirements: z.object({ environment: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).max(100).default([]), integrations: z.array(id).max(100).default([]), models: z.array(id).max(100).default([]) }).strict(),
  durability: z.object({ store: z.object({ kind: z.literal("file"), root: path }).strict() }).strict().optional(),
}).strict().superRefine((project, context) => {
  const seen = new Set<string>();
  for (const [index, item] of project.workflows.entries()) {
    const ref = `${item.id}@${item.version}`;
    if (seen.has(ref)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["workflows", index], message: `duplicate workflow registration ${ref}` });
    seen.add(ref);
  }
});

export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;
export type ProjectDiagnosticStatus = "READY" | "BLOCKED" | "NOT_VERIFIED" | "UNAVAILABLE";
export interface ProjectDiagnostic { code: string; component: string; status: ProjectDiagnosticStatus; severity: "info" | "error"; explanation: string; remediation: string }
export interface ProjectWorkflow { id: string; version: string; displayName?: string; source: string; status: ProjectDiagnosticStatus; planFingerprint?: string; diagnostics: readonly WorkflowDiagnostic[]; evidence: "static_compilation" }
export interface ProjectInspection { status: ProjectDiagnosticStatus; manifest?: ProjectManifest; diagnostics: readonly ProjectDiagnostic[]; workflows: readonly ProjectWorkflow[] }

const failure = (code: string, component: string, explanation: string, remediation: string): ProjectDiagnostic => ({ code, component, status: "BLOCKED", severity: "error", explanation, remediation });

/** Refuses traversal and every symlink in the path, including the final file. */
export function projectFile(root: string, source: string): string {
  if (!path.safeParse(source).success) throw new Error("unsafe project-relative path");
  const base = realpathSync(root);
  let current = base;
  for (const segment of source.split("/")) {
    current = resolve(current, segment);
    const rel = relative(base, current);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("path escapes project");
    if (lstatSync(current).isSymbolicLink()) throw new Error("symlink in project path");
  }
  return current;
}

/** Static inspection is intentionally incapable of executing the trusted host. */
/** `environment` is what the project host will see. In hosted mode that is one tenant's own, never the process's. */
export function inspectProject(root: string, installedFrameworkVersion: string, environment: Readonly<Record<string, string | undefined>> = process.env): ProjectInspection {
  const diagnostics: ProjectDiagnostic[] = [];
  let manifest: ProjectManifest;
  try {
    const file = projectFile(root, "aao.project.json");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("manifest unavailable or too large");
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isJsonSafe(parsed)) throw new Error("manifest is not bounded JSON-safe data");
    if (parsed && typeof parsed === "object" && "schemaVersion" in parsed && (parsed as { schemaVersion: unknown }).schemaVersion !== 1) {
      diagnostics.push(failure("PROJECT_SCHEMA_UNSUPPORTED", "aao.project.json", "Project manifest schema version is unsupported.", "Use schemaVersion 1 or a compatible AAO CLI."));
      return { status: "BLOCKED", diagnostics, workflows: [] };
    }
    const result = ProjectManifestSchema.safeParse(parsed);
    if (!result.success) {
      diagnostics.push(failure("PROJECT_MANIFEST_INVALID", "aao.project.json", "Project manifest does not match schema version 1.", "Correct the fields and paths in aao.project.json."));
      return { status: "BLOCKED", diagnostics, workflows: [] };
    }
    manifest = result.data;
  } catch {
    diagnostics.push(failure("PROJECT_MANIFEST_UNAVAILABLE", "aao.project.json", "Project manifest is unavailable or unreadable.", "Run aao init <name> or select a valid project directory."));
    return { status: "BLOCKED", diagnostics, workflows: [] };
  }
  diagnostics.push({ code: "PROJECT_MANIFEST_READY", component: "aao.project.json", status: "READY", severity: "info", explanation: "Project manifest matches schema version 1.", remediation: "No action required." });
  if (manifest.framework.version !== installedFrameworkVersion) diagnostics.push(failure("PROJECT_FRAMEWORK_INCOMPATIBLE", "package.json", "Installed Framework version differs from the exact project pin.", `Install @aao/framework@${manifest.framework.version}.`));
  try {
    const base = realpathSync(root);
    const installedPath = realpathSync(resolve(base, "node_modules/@aao/framework/package.json"));
    const rel = relative(base, installedPath);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("external installation");
    const installed: unknown = JSON.parse(readFileSync(installedPath, "utf8"));
    if ((installed as { version?: unknown }).version !== manifest.framework.version) diagnostics.push(failure("PROJECT_FRAMEWORK_INSTALL_MISMATCH", "node_modules/@aao/framework", "Project Framework installation differs from its manifest pin.", `Install @aao/framework@${manifest.framework.version} in the project.`));
  } catch { diagnostics.push(failure("PROJECT_FRAMEWORK_UNAVAILABLE", "node_modules/@aao/framework", "Project Framework installation is unavailable.", "Install the generated project's dependencies explicitly from the qualified SDK registry.")); }
  const major = Number(process.versions.node.split(".")[0]);
  if (major !== 22) diagnostics.push(failure("PROJECT_RUNTIME_UNSUPPORTED", "node", "The current Node runtime is outside the qualified LTS line.", "Use Node 22 LTS."));
  try { if (!lstatSync(projectFile(root, manifest.host.entry)).isFile() || extname(manifest.host.entry) !== ".js") throw new Error("invalid host"); }
  catch { diagnostics.push(failure("PROJECT_HOST_UNAVAILABLE", manifest.host.entry, "Compiled trusted host is unavailable.", "Compile the project with npm run build; choose it explicitly for trusted checks and execution.")); }
  if (manifest.host.reviewEntry) {
    try { if (!lstatSync(projectFile(root, manifest.host.reviewEntry)).isFile() || extname(manifest.host.reviewEntry) !== ".js") throw new Error("invalid host"); }
    catch { diagnostics.push(failure("PROJECT_HOST_UNAVAILABLE", manifest.host.reviewEntry, "Compiled reviewer host is unavailable.", "Compile the project with npm run build; choose the review host explicitly for approval decisions.")); }
  }
  const workflows: ProjectWorkflow[] = [];
  for (const item of manifest.workflows) {
    try {
      const file = projectFile(root, item.source);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("invalid workflow source");
      const format = extname(file) === ".json" ? "json" : extname(file) === ".yaml" || extname(file) === ".yml" ? "yaml" : undefined;
      if (!format) throw new Error("unsupported workflow source");
      const compiled = compileWorkflowSource(readFileSync(file, "utf8"), format);
      if (!compiled.ok) {
        diagnostics.push(failure("PROJECT_WORKFLOW_INVALID", item.source, "Workflow failed canonical validation or compilation.", `Run aao workflow validate ${item.source}.`));
        workflows.push({ ...item, status: "BLOCKED", diagnostics: compiled.diagnostics, evidence: "static_compilation" });
      } else if (compiled.plan.workflow.id !== item.id || compiled.plan.workflow.version !== item.version) {
        diagnostics.push(failure("PROJECT_WORKFLOW_MISMATCH", item.source, "Workflow identity differs from its manifest registration.", "Make the workflow ID and version match the project manifest."));
        workflows.push({ ...item, status: "BLOCKED", diagnostics: [], evidence: "static_compilation" });
      } else {
        workflows.push({ ...item, displayName: compiled.plan.workflow.name, status: "NOT_VERIFIED", planFingerprint: fingerprintCompiledPlan(compiled.plan), diagnostics: [], evidence: "static_compilation" });
      }
    } catch {
      diagnostics.push(failure("PROJECT_WORKFLOW_UNAVAILABLE", item.source, "Workflow source is missing, unsafe, or unreadable.", "Restore the registered project-relative workflow file without symlinks."));
      workflows.push({ ...item, status: "BLOCKED", diagnostics: [], evidence: "static_compilation" });
    }
  }
  for (const key of manifest.requirements.environment) if (environment[key] === undefined) diagnostics.push(failure("PROJECT_ENV_MISSING", key, "A declared environment key is missing.", `Set ${key} in the trusted host environment.`));
  for (const integration of manifest.requirements.integrations) diagnostics.push({ code: "PROJECT_INTEGRATION_NOT_VERIFIED", component: integration, status: "UNAVAILABLE", severity: "info", explanation: "Static inspection cannot attest a host integration.", remediation: "Select and run the trusted host for integration verification." });
  for (const model of manifest.requirements.models) diagnostics.push({ code: "PROJECT_MODEL_NOT_VERIFIED", component: model, status: "UNAVAILABLE", severity: "info", explanation: "Static inspection cannot attest a host model adapter.", remediation: "Select and run the trusted host for model verification." });
  if (diagnostics.some((item) => item.status === "BLOCKED")) return { status: "BLOCKED", manifest, diagnostics, workflows };
  if (manifest.durability) {
    try {
      const dir = projectFile(root, manifest.durability.store.root);
      if (lstatSync(dir).isSymbolicLink()) throw new Error("symlink");
    } catch {
      diagnostics.push({ code: "PROJECT_DURABILITY_NOT_VERIFIED", component: manifest.durability.store.root, status: "NOT_VERIFIED", severity: "info", explanation: "Declared local durability root is not yet present.", remediation: "The trusted host creates the store on first durable run." });
    }
  }
  diagnostics.push({ code: "PROJECT_HOST_NOT_VERIFIED", component: manifest.host.entry, status: "NOT_VERIFIED", severity: "info", explanation: "Static inspection cannot attest host registrations or identity.", remediation: "Run aao doctor --host <compiled-entry> --trust-host to execute the selected trusted host." });
  return { status: "NOT_VERIFIED", manifest, diagnostics, workflows };
}

export { checkHost, loadTenantHost, loadTrustedHost, probeTenantHost, readWorkflowSource, type ProjectHostContext, type ProjectParticipant, type TrustedHost } from "./host.js";
export { AAO_SDK_PRERELEASE } from "../sdk-identity.js";
