import type { Workflow } from "@aao/contracts";
import type { DurableBackend } from "@aao/durability";
import { AAO_SDK_PRERELEASE, inspectProject, loadTrustedHost, readWorkflowSource, type TrustedHost } from "@aao/framework/project";
import { compileWorkflowSource } from "@aao/workflow-dsl";

export interface WorkerProject {
  readonly app: TrustedHost["app"];
  readonly backend: DurableBackend;
  readonly workflow: (id: string, version: string) => Workflow | undefined;
}

/** Loads the requester's host. A worker acts for the requester and never holds the reviewer's authority. */
export async function loadWorkerProject(root: string): Promise<WorkerProject> {
  // The host reads this to find its project files.
  process.env.AAO_PROJECT_ROOT = root;
  const manifest = inspectProject(root, AAO_SDK_PRERELEASE).manifest;
  if (!manifest) throw new Error("The project manifest is not readable.");
  const host = await loadTrustedHost(root, manifest.host.entry, AAO_SDK_PRERELEASE);
  if (!host.durability) throw new Error("The project host has no shared durable backend. A worker needs one, for example Postgres through AAO_DATABASE_URL.");
  const workflows = new Map<string, Workflow>();
  for (const item of manifest.workflows) {
    const source = readWorkflowSource(root, item.source);
    const compiled = compileWorkflowSource(source.text, source.format);
    if (!compiled.ok) throw new Error(`Workflow ${item.id}@${item.version} does not compile.`);
    workflows.set(`${item.id}@${item.version}`, compiled.plan.workflow);
  }
  return { app: host.app, backend: host.durability, workflow: (id, version) => workflows.get(`${id}@${version}`) };
}
