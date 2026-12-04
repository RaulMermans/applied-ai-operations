import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isLoopbackHost, loadControlPlaneConfig } from "@aao/config";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { buildApp } from "../app.js";
import { createProjectInspectionSource, createStudioHost } from "./project-source.js";
import { createStudioSessionStore } from "./session.js";

export interface StartStudioOptions {
  readonly cwd: string;
  readonly project?: string;
  readonly demo?: boolean;
  readonly port?: number;
  readonly host?: string;
}

function studioDistRoot(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidate = resolve(here, "../../../studio/dist");
  return existsSync(join(candidate, "index.html")) ? candidate : undefined;
}

export async function startStudio(options: StartStudioOptions): Promise<{
  close: () => Promise<void>;
  port: number;
  host: string;
  bootstrapToken: string;
  url: string;
}> {
  const config = loadControlPlaneConfig({
    ...process.env,
    ...(options.host ? { AAO_CONTROL_PLANE_HOST: options.host } : {}),
    ...(options.port !== undefined ? { AAO_CONTROL_PLANE_PORT: String(options.port) } : {}),
  });
  if (!isLoopbackHost(config.host)) {
    throw new Error("Studio binds loopback only.");
  }
  const demo = options.demo === true || options.project === undefined;
  const projectRoot = options.project ? resolve(options.cwd, options.project) : undefined;
  const inspectionSource = demo
    ? await createCanonicalDemoInspectionSource({ includeExtendedRuns: true })
    : createProjectInspectionSource(projectRoot!);
  const studio = createStudioHost({
    mode: demo ? "demo" : "project",
    ...(projectRoot ? { projectRoot } : {}),
    inspectionSource,
  });
  const sessions = createStudioSessionStore();
  const app = buildApp({
    inspectionSource,
    studio,
    studioSessions: sessions,
    studioDistRoot: studioDistRoot(),
  });
  await app.listen({ host: config.host, port: config.port });
  const url = `http://${config.host}:${config.port}/studio`;
  process.stdout.write(`AAO Studio (${demo ? "demonstration fixtures" : "trusted local project"})\n`);
  process.stdout.write(`Open ${url}\n`);
  process.stdout.write("Paste the operator token into Studio. It is never placed in the URL, browser storage, or logs.\n");
  process.stdout.write(`AAO_STUDIO_OPERATOR_TOKEN=${sessions.bootstrapToken}\n`);
  return {
    port: config.port,
    host: config.host,
    bootstrapToken: sessions.bootstrapToken,
    url,
    close: () => app.close(),
  };
}
