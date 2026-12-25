import { lstatSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import type { Principal } from "@aao/contracts";
import type { DurableBackend, TenantParticipant, TenantScope } from "@aao/durability";
import type { AAOApp } from "../app.js";
import { inspectProject, projectFile, type ProjectManifest } from "./index.js";

/** Someone that a unit of work involves. The host turns `roles` into its own Governance roles and permissions. */
export interface ProjectParticipant {
  readonly principal: Principal;
  readonly roles: readonly ("requester" | "reviewer")[];
}

/**
 * What AAO attests to a project host in a hosted installation (ADR-052). All
 * of it comes from verified credentials and stored Runs. `createProjectHost`
 * gets no context in local mode, where the host attests its own principal.
 *
 * The host must act as `principal`, build Governance from `participants`,
 * keep all state in `durability`, and read credentials from `environment`
 * and never from the process.
 */
export interface ProjectHostContext {
  readonly tenantId: string;
  readonly principal: Principal;
  readonly participants: readonly ProjectParticipant[];
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly durability: DurableBackend;
}

export interface TrustedHost {
  readonly app: AAOApp;
  readonly registrations: ProjectManifest["workflows"];
  readonly attestedPrincipal?: Principal;
  /** The shared backend this host built its app on (ADR-051). Absent with the file store. */
  readonly durability?: DurableBackend;
  readonly entry: string;
}

function selectedHostFile(root: string, manifest: ProjectManifest, entry: string): string {
  if (entry !== manifest.host.entry && entry !== manifest.host.reviewEntry) {
    throw new Error("selected host must exactly match a project manifest host entry");
  }
  const file = projectFile(root, entry);
  if (extname(file) !== ".js" || !lstatSync(file).isFile()) {
    throw new Error("unsupported host");
  }
  return file;
}

/** The checks that every loader applies to what `createProjectHost` returned. */
export function checkHost(host: unknown, manifest: ProjectManifest): Omit<TrustedHost, "entry"> {
  if (!host || typeof host !== "object") throw new Error("trusted host returned an invalid registration");
  const candidate = host as Partial<TrustedHost>;
  if (!candidate.app || candidate.app.apiVersion !== 1 || typeof candidate.app.prepareWorkflow !== "function" || !Array.isArray(candidate.registrations)) {
    throw new Error("trusted host must return a Framework app and workflow registrations");
  }
  if (candidate.attestedPrincipal !== undefined && (typeof candidate.attestedPrincipal !== "object" || candidate.attestedPrincipal === null || typeof candidate.attestedPrincipal.id !== "string" || typeof candidate.attestedPrincipal.type !== "string")) {
    throw new Error("trusted host attestedPrincipal must be a principal");
  }
  const { durability } = candidate;
  if (durability !== undefined && (typeof durability.transact !== "function" || typeof durability.runLeased !== "function" || !candidate.app.durable)) {
    throw new Error("trusted host durability must be the shared backend that its app uses");
  }
  const expected = manifest.workflows.map((item) => `${item.id}@${item.version}:${item.source}`).sort();
  const actual = candidate.registrations.map((item) => `${item.id}@${item.version}:${item.source}`).sort();
  if (expected.length !== actual.length || expected.some((item, index) => item !== actual[index])) {
    throw new Error("trusted host registrations differ from the project manifest");
  }
  return candidate as Omit<TrustedHost, "entry">;
}

/**
 * Imports and checks one host entry that the project manifest names. This
 * runs project code, so call it only for a project the operator trusts.
 * Studio and the worker share it, and so apply the same checks.
 */
export async function loadTrustedHost(root: string, entry: string, installedFrameworkVersion: string, context?: ProjectHostContext): Promise<TrustedHost> {
  const inspected = inspectProject(root, installedFrameworkVersion);
  if (!inspected.manifest) throw new Error("project manifest is invalid");
  const manifest = inspected.manifest;
  const file = selectedHostFile(root, manifest, entry);
  const module: unknown = await import(pathToFileURL(file).href);
  const factory = (module as { createProjectHost?: unknown }).createProjectHost;
  if (typeof factory !== "function") throw new Error("trusted host missing createProjectHost");
  const host: unknown = await (context ? factory(context) : factory());
  const candidate = checkHost(host, manifest);
  const { durability } = candidate;
  // A host written for one operator ignores the context. It would act as the wrong person, so it is refused.
  if (context && (durability !== context.durability || candidate.attestedPrincipal?.id !== context.principal.id || candidate.attestedPrincipal.type !== context.principal.type)) {
    throw new Error("trusted host does not support hosted mode: createProjectHost must use the context it is given");
  }
  return { app: candidate.app, registrations: candidate.registrations, attestedPrincipal: candidate.attestedPrincipal, ...(durability ? { durability } : {}), entry };
}

/**
 * Loads the project host that acts for one person or key of one tenant
 * (ADR-052). `involves` adds the other people that the work is about, such as
 * the approver. Everyone's roles are read now, so someone who was disabled
 * has no authority here, whatever they started earlier.
 */
export async function loadTenantHost(options: {
  root: string;
  entry: string;
  installedFrameworkVersion: string;
  tenant: TenantScope;
  environment: ProjectHostContext["environment"];
  principal: Principal;
  role: "requester" | "reviewer";
  involves?: readonly string[];
}): Promise<{ host: TrustedHost; participants: readonly TenantParticipant[] }> {
  const { principal, role, tenant } = options;
  const participants = await tenant.directory.participants([...new Set([principal.id, ...options.involves ?? []])]);
  if (!participants.some((item) => item.principal.id === principal.id && item.principal.type === principal.type && item.roles.includes(role))) {
    throw Object.assign(new Error(`This identity is not an active ${role} of the tenant.`), { code: "TENANT_ACTOR_NOT_ACTIVE" });
  }
  const host = await loadTrustedHost(options.root, options.entry, options.installedFrameworkVersion, {
    tenantId: tenant.tenantId, principal, environment: options.environment, durability: tenant.backend,
    participants: participants.map((item) => ({ principal: item.principal, roles: item.roles })),
  });
  return { host, participants };
}

/**
 * Loads the host once for a tenant at startup, as a participant that exists
 * nowhere, so a missing credential or a host without hosted support stops the
 * process and not a customer's Run.
 */
export async function probeTenantHost(options: { root: string; entry: string; installedFrameworkVersion: string; tenant: TenantScope; environment: ProjectHostContext["environment"] }): Promise<void> {
  const principal: Principal = { id: "aao.startup-check", type: "user" };
  await loadTrustedHost(options.root, options.entry, options.installedFrameworkVersion, {
    tenantId: options.tenant.tenantId, principal, participants: [{ principal, roles: ["requester", "reviewer"] }], environment: options.environment, durability: options.tenant.backend,
  });
}

export function readWorkflowSource(root: string, source: string): { text: string; format: "yaml" | "json" } {
  const file = projectFile(root, source);
  return { text: readFileSync(file, "utf8"), format: extname(file) === ".json" ? "json" : "yaml" };
}
