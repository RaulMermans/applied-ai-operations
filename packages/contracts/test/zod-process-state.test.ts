import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WorkflowSchema } from "../src/index.js";
import { governedOperationalWorkflowFixture, minimalWorkflowFixture } from "./fixtures.js";

const packagesRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

function walkTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== "dist") return walkTs(path);
    return entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

describe("AAO does not use Zod global configuration or registry APIs", () => {
  it("production sources never call z.config, globalRegistry, or .register on Zod schemas", () => {
    const files = readdirSync(packagesRoot).flatMap((pkg) => {
      try {
        return walkTs(join(packagesRoot, pkg, "src"));
      } catch {
        return [];
      }
    });
    expect(files.length).toBeGreaterThan(50);
    const forbidden = /\bz\.config\s*\(|\bglobalRegistry\b|\.register\s*\(\s*[A-Za-z0-9_]*Schema/;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(forbidden.test(content), file).toBe(false);
    }
  });

  it("two independent schema parses do not share application data", () => {
    const a = WorkflowSchema.safeParse(minimalWorkflowFixture);
    const b = WorkflowSchema.safeParse(governedOperationalWorkflowFixture);
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    if (!a.success || !b.success) return;
    expect(a.data.id).not.toBe(b.data.id);
    expect(a.data.nodes[0]!.id).toBe("intake");
    expect(b.data.nodes[0]!.id).toBe("classify");
  });
});
