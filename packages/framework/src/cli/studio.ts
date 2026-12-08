import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseOptions } from "./args.js";
import { CliError, type CliResult } from "./output.js";

/**
 * Optional Studio startup. Resolves @aao/control-plane at runtime so the
 * Framework SDK closure does not take frontend or Fastify dependencies.
 */
export async function studioCommand(args: readonly string[], cwd: string): Promise<CliResult> {
  const parsed = parseOptions(args, { values: ["--project", "--port"], booleans: ["--demo"] });
  if (parsed.booleans.has("--demo") && parsed.values["--project"]) {
    throw new CliError("AAO_CLI_INVALID_OPTION", "choose either --demo or --project");
  }
  const port = parsed.values["--port"];
  if (port !== undefined && !/^\d+$/.test(port)) throw new CliError("AAO_CLI_INVALID_OPTION", "--port must be an integer");
  const entry = resolveStudioEntry(cwd);
  if (!entry) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "ERROR AAO_STUDIO_UNAVAILABLE: Studio is optional. Install the optional @aao/control-plane and @aao/studio packages, or build them in this repository, then retry. An installed Framework SDK does not include the frontend.\n",
    };
  }
  const module = await import(pathToFileURL(entry).href) as {
    startStudio: (options: { cwd: string; project?: string; demo?: boolean; port?: number }) => Promise<{ close: () => Promise<void> }>;
  };
  await module.startStudio({
    cwd,
    demo: parsed.booleans.has("--demo") || parsed.values["--project"] === undefined,
    ...(parsed.values["--project"] ? { project: parsed.values["--project"] } : {}),
    ...(port ? { port: Number(port) } : {}),
  });
  return { exitCode: 0, stdout: "", stderr: "" };
}

function resolveStudioEntry(cwd: string): string | undefined {
  const require = createRequire(import.meta.url);
  const here = dirname(fileURLToPath(import.meta.url));
  for (const paths of [[cwd], [here]]) {
    try {
      return require.resolve("@aao/control-plane/studio", { paths });
    } catch {
      /* optional package */
    }
  }
  const candidate = resolve(here, "../../../../apps/control-plane/dist/studio/start.js");
  return existsSync(candidate) ? candidate : undefined;
}

