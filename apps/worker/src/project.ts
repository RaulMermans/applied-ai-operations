import type { Workflow } from "@aao/contracts";
import { loadHostedInstallation, type EnvRecord } from "@aao/config";
import type { DurableBackend, DurableJob } from "@aao/durability";
import { AAO_SDK_PRERELEASE, inspectProject, loadTenantHost, loadTrustedHost, probeTenantHost, readWorkflowSource, type ProjectManifest, type TrustedHost } from "@aao/framework/project";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import type { JobBackend } from "./runner.js";

/** The app that acts for one job, or the code that parks the job because nobody may act for it. */
export type JobHost = { readonly app: TrustedHost["app"]; readonly backend: DurableBackend } | { readonly refused: string };

export interface WorkerProject {
  readonly kind: string;
  /** One per tenant. Local mode has one. */
  readonly backends: readonly JobBackend[];
  readonly hostFor: (job: DurableJob, tenantId: string) => Promise<JobHost>;
  readonly workflow: (id: string, version: string) => Workflow | undefined;
  check(): Promise<void>;
  close(): Promise<void>;
}

function manifestOf(root: string): ProjectManifest {
  // The host reads this to find its project files.
  process.env.AAO_PROJECT_ROOT = root;
  const { manifest } = inspectProject(root, AAO_SDK_PRERELEASE);
  if (!manifest) throw new Error("The project manifest is not readable.");
  return manifest;
}

function workflowsOf(root: string, manifest: ProjectManifest): WorkerProject["workflow"] {
  const workflows = new Map<string, Workflow>();
  for (const item of manifest.workflows) {
    const source = readWorkflowSource(root, item.source);
    const compiled = compileWorkflowSource(source.text, source.format);
    if (!compiled.ok) throw new Error(`Workflow ${item.id}@${item.version} does not compile.`);
    workflows.set(`${item.id}@${item.version}`, compiled.plan.workflow);
  }
  return (id, version) => workflows.get(`${id}@${version}`);
}

/** Local mode. The project host names the one requester, and the worker never holds the reviewer's authority. */
export async function loadWorkerProject(root: string): Promise<WorkerProject> {
  const manifest = manifestOf(root);
  const host = await loadTrustedHost(root, manifest.host.entry, AAO_SDK_PRERELEASE);
  const backend = host.durability;
  if (!backend) throw new Error("The project host has no shared durable backend. A worker needs one, for example Postgres through AAO_DATABASE_URL.");
  return {
    kind: backend.kind, backends: [backend], workflow: workflowsOf(root, manifest),
    hostFor: async (job) => (job.requester && job.requester.id !== host.attestedPrincipal?.id ? { refused: "DURABLE_RUN_OWNER_MISMATCH" } : { app: host.app, backend }),
    check: () => backend.check(), close: () => backend.close(),
  };
}

/**
 * Hosted mode (ADR-052). The worker has no requester of its own. Each job
 * brings its tenant and its requester, and gets a host built for exactly
 * those two, with that tenant's credentials.
 */
export async function loadHostedWorkerProject(root: string, env: EnvRecord): Promise<WorkerProject> {
  const installation = loadHostedInstallation(env);
  const manifest = manifestOf(root);
  const { createPostgresTenancy } = await import("@aao/durability-postgres");
  const tenancy = createPostgresTenancy({ connectionString: installation.databaseUrl, projectId: installation.databaseProjectId ?? manifest.id });
  const tenants = new Map(installation.config.tenants.map(({ id }) => [id, tenancy.forTenant(id)]));
  await tenancy.check();
  for (const [id, tenant] of tenants) await probeTenantHost({ root, entry: manifest.host.entry, installedFrameworkVersion: AAO_SDK_PRERELEASE, tenant, environment: installation.environments.get(id)! });
  return {
    kind: tenancy.kind, backends: [...tenants.values()].map((tenant) => tenant.backend), workflow: workflowsOf(root, manifest),
    check: () => tenancy.check(), close: () => tenancy.close(),
    async hostFor(job, tenantId) {
      const tenant = tenants.get(tenantId)!;
      const { backend } = tenant;
      const requester = (await backend.store.getRun(job.runId))?.requester ?? job.requester;
      if (!requester) return { refused: "REQUESTER_UNKNOWN" };
      if (job.requester?.id !== requester.id || job.requester.type !== requester.type) return { refused: "DURABLE_RUN_OWNER_MISMATCH" };
      const approver = job.payload.kind === "start" ? [] : (await backend.snapshot()).approvals.list!().flatMap((item) => (item.runId === job.runId && item.resolvedBy ? [item.resolvedBy.id] : []));
      try {
        const { host } = await loadTenantHost({ root, entry: manifest.host.entry, installedFrameworkVersion: AAO_SDK_PRERELEASE, tenant, environment: installation.environments.get(tenantId)!, principal: requester, role: "requester", involves: approver });
        return { app: host.app, backend };
      } catch (error) {
        // The requester was disabled, or their key was revoked. A person must decide what happens to the Run.
        if ((error as { code?: unknown }).code === "TENANT_ACTOR_NOT_ACTIVE") return { refused: "REQUESTER_NOT_ACTIVE" };
        throw error;
      }
    },
  };
}
