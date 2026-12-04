import { isLoopbackHost, loadControlPlaneConfig } from "@aao/config";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { buildApp } from "./app.js";
import { createProjectInspectionSource, createStudioHost } from "./studio/project-source.js";
import { createStudioSessionStore } from "./studio/session.js";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function log(event: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ service: "aao-control-plane", event, ...extra }));
}

function argValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  return argv[index + 1];
}

function studioDistRoot(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidate = resolve(here, "../../studio/dist");
  return existsSync(join(candidate, "index.html")) ? candidate : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const config = loadControlPlaneConfig(process.env);
  const demo = argv.includes("--demo");
  const project = argValue(argv, "--project");
  if (project && demo) {
    throw new Error("Choose either --demo or --project, not both.");
  }
  const useDemo = demo || project === undefined;
  const inspectionSource = !isLoopbackHost(config.host)
    ? undefined
    : useDemo
      ? await createCanonicalDemoInspectionSource({ includeExtendedRuns: true })
      : createProjectInspectionSource(resolve(process.cwd(), project!));
  if (inspectionSource === undefined) log("inspection_disabled", { reason: "non_loopback_host" });
  const sessions = createStudioSessionStore();
  const studio = inspectionSource
    ? createStudioHost({
        mode: useDemo ? "demo" : "project",
        ...(project ? { projectRoot: resolve(process.cwd(), project) } : {}),
        inspectionSource,
      })
    : undefined;
  const app = buildApp({
    ...(inspectionSource ? { inspectionSource } : {}),
    ...(studio ? { studio, studioSessions: sessions, studioDistRoot: studioDistRoot() } : {}),
  });

  await app.listen({ host: config.host, port: config.port });
  log("started", { environment: config.env, port: config.port, studio: useDemo ? "demo" : "project" });
  if (studio) {
    process.stdout.write(`Open http://${config.host}:${config.port}/studio\n`);
    process.stdout.write(`AAO_STUDIO_OPERATOR_TOKEN=${sessions.bootstrapToken}\n`);
  }

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    log("shutting_down", { signal });
    app
      .close()
      .then(() => {
        log("stopped");
        process.exit(0);
      })
      .catch(() => {
        console.error(JSON.stringify({ service: "aao-control-plane", event: "shutdown_failed" }));
        process.exit(1);
      });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch(() => {
  console.error(JSON.stringify({ service: "aao-control-plane", event: "startup_failed" }));
  process.exit(1);
});
