import { requiredVariable, type EnvRecord, type HostedInstallation, type HostedTenant } from "@aao/config";
import type { TenancyBackend, TenantDirectory, TenantScope } from "@aao/durability";
import { loadTenantHost, probeTenantHost, type ProjectManifest } from "@aao/framework/project";
import { tenantRemoteConfig } from "../remote/config.js";
import { createRemoteApprovals, type RemoteApprovals } from "../remote/service.js";
import { createOperations, type OperationalCapability, type StudioOperationRuntime } from "../studio/operations.js";
import { FRAMEWORK_PIN } from "../studio/pin.js";
import { createProjectInspectionSource, createProjectStudioAggregation, createStudioHost, type StudioHostContext } from "../studio/project-source.js";
import { deriveKey } from "./sessions.js";

/** Everything the control plane uses for one tenant. Nothing in it can reach another one. */
export interface TenantRuntime {
  readonly config: HostedTenant;
  readonly scope: TenantScope;
  readonly host: StudioHostContext;
  readonly remote?: RemoteApprovals;
}

const forbidden = (message: string) => Object.assign(new Error(message), { code: "STUDIO_FORBIDDEN" });

/** Who created the key that started a Run. That person asked for the Run, so they do not approve it. */
async function creatorOf(directory: TenantDirectory, requesterId: string): Promise<string | undefined> {
  const keyId = /^apikey\.(.+)$/.exec(requesterId)?.[1];
  return keyId ? (await directory.apiKey(keyId))?.record.createdBy : undefined;
}

export async function createTenantRuntime(options: {
  root: string;
  manifest: ProjectManifest;
  installation: HostedInstallation;
  tenancy: TenancyBackend;
  tenant: HostedTenant;
  env: EnvRecord;
  secret: string;
}): Promise<TenantRuntime> {
  const { root, manifest, installation, tenant: config } = options;
  const scope = options.tenancy.forTenant(config.id);
  const { backend, directory } = scope;
  const environment = installation.environments.get(config.id)!;
  const entry = manifest.host.entry;
  await probeTenantHost({ root, entry, installedFrameworkVersion: FRAMEWORK_PIN, tenant: scope, environment });

  const capability: OperationalCapability = { enabled: true, reason: "Your role decides what you may do. Workers run the work." };
  const base = createOperations({
    projectRoot: root, manifest, capability, backend,
    // One app per request. It acts as the signed-in person or key and knows nobody else's authority.
    async hostFor({ principal, authority }, involves) {
      if (authority === "inspect") throw forbidden("Your role can only read.");
      try {
        return (await loadTenantHost({ root, entry, installedFrameworkVersion: FRAMEWORK_PIN, tenant: scope, environment, principal, role: authority === "review" ? "reviewer" : "requester", involves })).host;
      } catch (error) {
        throw (error as { code?: unknown }).code === "TENANT_ACTOR_NOT_ACTIVE" ? forbidden("Your account may not do that.") : error;
      }
    },
  });
  const operations: StudioOperationRuntime = {
    ...base,
    async resolveApproval(identity, input, provenance, link) {
      const requester = (await backend.snapshot({ approvalId: input.approvalId })).approvals.get(input.approvalId)?.requestedBy;
      if (requester && (await creatorOf(directory, requester.id)) === identity.principal.id) throw forbidden("You created the key that started this Run. Someone else must decide.");
      return base.resolveApproval(identity, input, provenance, link);
    },
  };

  const publicOrigin = installation.config.publicOrigin;
  const remoteConfig = tenantRemoteConfig(config, options.env, { tokenSecret: deriveKey(options.secret, "remote-approval"), publicOrigin });
  const remote = remoteConfig ? createRemoteApprovals({
    config: remoteConfig, operations, studio: createProjectStudioAggregation(root, undefined, backend, environment), studioUrl: `${publicOrigin}/studio`,
    tenant: {
      id: config.id, name: config.name,
      async reviewersFor(requesterId) {
        const creator = await creatorOf(directory, requesterId);
        return (await directory.members()).filter((item) => item.status === "active" && item.roles.includes("reviewer") && item.actorId !== requesterId && item.actorId !== creator).map((item) => item.actorId);
      },
    },
  }) : undefined;
  const host = createStudioHost({
    mode: "project", projectRoot: root, inspectionSource: createProjectInspectionSource(root, undefined, backend, environment), operations,
    ...(remote ? { remote } : {}), allowedOrigin: publicOrigin, environment,
  });
  return { config, scope, host, ...(remote ? { remote } : {}) };
}

/** Reads the one secret that hosted mode needs. */
export const authSecret = (env: EnvRecord): string => requiredVariable(env, "AAO_AUTH_SECRET", 32);
