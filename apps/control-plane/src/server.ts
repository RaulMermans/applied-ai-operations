import { isStoreVersionError } from "@aao/durability";
import { startStudio } from "./studio/start.js";

function argValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  return argv[index + 1];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const demo = argv.includes("--demo");
  const project = argValue(argv, "--project");
  if (project && demo) {
    throw new Error("Choose either --demo or --project, not both.");
  }
  const started = await startStudio({
    cwd: process.cwd(),
    demo: demo || project === undefined,
    ...(project ? { project } : {}),
  });

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    started.close().then(() => process.exit(0)).catch(() => process.exit(1));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  // Only this error is written for an operator. Others can hold a path or a driver text.
  const reason = isStoreVersionError(error) ? { reason: error.message } : {};
  console.error(JSON.stringify({ service: "aao-control-plane", event: "startup_failed", ...reason }));
  process.exit(1);
});
