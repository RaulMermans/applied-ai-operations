import { readFileSync, statSync } from "node:fs";
import { projectFile } from "@aao/framework/project";

const MAX_BYTES = 8 * 1024;

/** The project's own sample input, `examples/input.json`, so the start form suggests something that fits this project. Optional. */
export function readExampleInput(projectRoot: string): Record<string, unknown> | undefined {
  try {
    const file = projectFile(projectRoot, "examples/input.json");
    if (statSync(file).size > MAX_BYTES) return undefined;
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}
