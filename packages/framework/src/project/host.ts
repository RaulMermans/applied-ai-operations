import { lstatSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import type { Principal } from "@aao/contracts";
import type { DurableBackend } from "@aao/durability";
import type { AAOApp } from "../app.js";
import { inspectProject, projectFile, type ProjectManifest } from "./index.js";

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
export async function loadTrustedHost(root: string, entry: string, installedFrameworkVersion: string): Promise<TrustedHost> {
  const inspected = inspectProject(root, installedFrameworkVersion);
  if (!inspected.manifest) throw new Error("project manifest is invalid");
  const manifest = inspected.manifest;
  const file = selectedHostFile(root, manifest, entry);
  const module: unknown = await import(pathToFileURL(file).href);
  const factory = (module as { createProjectHost?: unknown }).createProjectHost;
  if (typeof factory !== "function") throw new Error("trusted host missing createProjectHost");
  const host: unknown = await factory();
  const candidate = checkHost(host, manifest);
  const { durability } = candidate;
  return { app: candidate.app, registrations: candidate.registrations, attestedPrincipal: candidate.attestedPrincipal, ...(durability ? { durability } : {}), entry };
}

export function readWorkflowSource(root: string, source: string): { text: string; format: "yaml" | "json" } {
  const file = projectFile(root, source);
  return { text: readFileSync(file, "utf8"), format: extname(file) === ".json" ? "json" : "yaml" };
}
