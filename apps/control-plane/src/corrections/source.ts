import { ConfigValidationError, loadAuthMode, loadHostedInstallation, type EnvRecord } from "@aao/config";
import { LOCAL_TENANT, createFileDurabilityStore, type DurableBackend } from "@aao/durability";
import { inspectProject, projectFile } from "@aao/framework/project";
import { loadAuditEvents, loadBackendAudit } from "../studio/evidence.js";
import { FRAMEWORK_PIN } from "../studio/pin.js";
import { createProjectStudioAggregation } from "../studio/project-source.js";
import { loadTrustedHost } from "../studio/trusted-host.js";
import type { CorrectionSource } from "./export.js";

/** The credentials that this process holds, by the names that people give them. */
export function environmentSecrets(env: Readonly<Record<string, string | undefined>>): (readonly [string, string])[] {
  return Object.entries(env).flatMap(([name, value]) => value && value.length >= 8 && /key|token|secret|password|credential|database_url|webhook_url/i.test(name) ? [["credential", value] as const] : []);
}

export interface OpenedCorrections { readonly source: CorrectionSource; close(): Promise<void> }

async function fromBackend(root: string, backend: DurableBackend, environment: EnvRecord, secrets: CorrectionSource["secrets"]): Promise<CorrectionSource> {
  await backend.check();
  return {
    studio: createProjectStudioAggregation(root, undefined, backend, environment), store: await backend.snapshot(), secrets,
    audit: (runId) => loadBackendAudit(backend, [runId]),
  };
}

/**
 * Opens the records of exactly one tenant. In hosted mode the operator must
 * have agreed for that tenant (`correctionsExport`), because the cases hold
 * its business data and leave its database.
 */
export async function openCorrectionSource(options: { root: string; env: EnvRecord; tenantId?: string }): Promise<OpenedCorrections> {
  const { root, env, tenantId } = options;
  const { manifest } = inspectProject(root, FRAMEWORK_PIN, env);
  if (!manifest) throw new ConfigValidationError("The project manifest is not readable.");

  if (loadAuthMode(env) === "hosted-oidc") {
    const installation = loadHostedInstallation(env);
    const tenant = installation.config.tenants.find((item) => item.id === tenantId);
    if (!tenant) throw new ConfigValidationError("--tenant must name one tenant of the hosted configuration.");
    if (!tenant.correctionsExport) throw new ConfigValidationError(`Tenant ${tenant.id} has not agreed to the export. Set "correctionsExport": true for it in the hosted configuration.`);
    const { createPostgresTenancy } = await import("@aao/durability-postgres");
    const tenancy = createPostgresTenancy({ connectionString: installation.databaseUrl, projectId: installation.databaseProjectId ?? manifest.id });
    try {
      return { source: await fromBackend(root, tenancy.forTenant(tenant.id).backend, installation.environments.get(tenant.id)!, environmentSecrets(env)), close: () => tenancy.close() };
    } catch (error) { await tenancy.close(); throw error; }
  }

  if (env.AAO_DATABASE_URL?.trim()) {
    if (tenantId !== LOCAL_TENANT) throw new ConfigValidationError(`A database can hold several tenants. Local mode uses --tenant ${LOCAL_TENANT}.`);
    const backend = (await loadTrustedHost(root, manifest.host.entry)).durability;
    if (!backend) throw new ConfigValidationError("AAO_DATABASE_URL is set, but the project host does not use a database.");
    try {
      return { source: await fromBackend(root, backend, env, environmentSecrets(env)), close: () => backend.close() };
    } catch (error) { await backend.close(); throw error; }
  }

  if (tenantId !== undefined) throw new ConfigValidationError("Local files have no tenants. Leave --tenant out.");
  const relative = manifest.durability?.store.root;
  if (!relative) throw new ConfigValidationError("The project names no durable store.");
  const storeRoot = projectFile(root, relative);
  return {
    source: {
      studio: createProjectStudioAggregation(root, undefined, undefined, env), store: createFileDurabilityStore({ root: storeRoot, access: "readonly" }), secrets: environmentSecrets(env),
      audit: (runId) => loadAuditEvents(storeRoot, [runId]),
    },
    close: async () => undefined,
  };
}
