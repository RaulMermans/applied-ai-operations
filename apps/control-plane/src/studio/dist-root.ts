import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function packagedStudioDist(paths: string[]): string | undefined {
  try {
    const pkg = dirname(createRequire(import.meta.url).resolve("@aao/studio/package.json", { paths }));
    const dist = join(pkg, "dist");
    return existsSync(join(dist, "index.html")) ? dist : undefined;
  } catch {
    return undefined;
  }
}

/** The built Studio: the installed package if there is one, else the one in this repository. */
export function studioDistRoot(cwd?: string): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(cwd ? [packagedStudioDist([cwd])] : []),
    packagedStudioDist([here]),
    resolve(here, "../../../studio/dist"),
  ];
  return candidates.find((candidate) => candidate !== undefined && existsSync(join(candidate, "index.html")));
}
