import { lstatSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import type { Principal } from "@aao/contracts";
import { inspectProject, projectFile, type ProjectManifest } from "@aao/framework/project";
import type { AAOApp } from "@aao/framework";
import { FRAMEWORK_PIN } from "./pin.js";

export interface TrustedHost {
  readonly app: AAOApp;
  readonly registrations: ProjectManifest["workflows"];
  readonly attestedPrincipal?: Principal;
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

export async function loadTrustedHost(root: string, entry: string): Promise<TrustedHost> {
  const inspected = inspectProject(root, FRAMEWORK_PIN);
  if (!inspected.manifest) throw new Error("project manifest is invalid");
  const manifest = inspected.manifest;
  const file = selectedHostFile(root, manifest, entry);
  const module: unknown = await import(pathToFileURL(file).href);
  const factory = (module as { createProjectHost?: unknown }).createProjectHost;
  if (typeof factory !== "function") throw new Error("trusted host missing createProjectHost");
  const host = await factory();
  if (!host || typeof host !== "object") throw new Error("trusted host returned an invalid registration");
  const candidate = host as Partial<TrustedHost>;
  if (!candidate.app || candidate.app.apiVersion !== 1 || typeof candidate.app.prepareWorkflow !== "function" || !Array.isArray(candidate.registrations)) {
    throw new Error("trusted host must return a Framework app and workflow registrations");
  }
  if (candidate.attestedPrincipal !== undefined && (typeof candidate.attestedPrincipal !== "object" || candidate.attestedPrincipal === null || typeof candidate.attestedPrincipal.id !== "string" || typeof candidate.attestedPrincipal.type !== "string")) {
    throw new Error("trusted host attestedPrincipal must be a principal");
  }
  const expected = manifest.workflows.map((item) => `${item.id}@${item.version}:${item.source}`).sort();
  const actual = candidate.registrations.map((item) => `${item.id}@${item.version}:${item.source}`).sort();
  if (expected.length !== actual.length || expected.some((item, index) => item !== actual[index])) {
    throw new Error("trusted host registrations differ from the project manifest");
  }
  return { app: candidate.app, registrations: candidate.registrations, attestedPrincipal: candidate.attestedPrincipal, entry };
}

export function readWorkflowSource(root: string, source: string): { text: string; format: "yaml" | "json" } {
  const file = projectFile(root, source);
  return { text: readFileSync(file, "utf8"), format: extname(file) === ".json" ? "json" : "yaml" };
}
