import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, writeFileSync, lstatSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CliError, type CliResult } from "./output.js";

import { AAO_SDK_PRERELEASE } from "../sdk-identity.js";
import { outboxStarter } from "./template-outbox.js";

const SDK_VERSION = AAO_SDK_PRERELEASE;
const starter = (id: string): Record<string, string> => ({
  "aao.project.json": JSON.stringify({ schemaVersion: 1, id, displayName: id, framework: { package: "@aao/framework", version: SDK_VERSION }, host: { entry: "dist/host.js" }, workflows: [{ id: "account-lookup", version: "1.0.0", source: "workflows/account-lookup.yaml" }], requirements: { environment: [], integrations: [], models: [] } }, null, 2) + "\n",
  "package.json": JSON.stringify({ name: id, private: true, version: "0.0.0", type: "module", engines: { node: ">=22.23.4 <23.0.0" }, scripts: { build: "tsc -p tsconfig.json" }, dependencies: { "@aao/framework": SDK_VERSION }, devDependencies: { "@types/node": "^22.15.3", typescript: "^5.8.3" } }, null, 2) + "\n",
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, outDir: "dist", rootDir: "src", skipLibCheck: true }, include: ["src/**/*.ts"] }, null, 2) + "\n",
  ".gitignore": "node_modules/\ndist/\n.env\n",
  "README.md": `# ${id}\n\nThis starter uses a simulated, read-only account provider. The demo principal in src/host.ts is not authentication for a real company. Replace it with a host-attested identity before using real data.\n\nThe SDK is a local release candidate, not yet published on public npm. Install from the qualified local registry described in the AAO SDK installation guide, then run:\n\n\`\`\`sh\nnpm install\nnpm run build\naao doctor\naao doctor --host dist/host.js --trust-host\naao workflow list\naao workflow validate workflows/account-lookup.yaml\naao workflow compile workflows/account-lookup.yaml\naao run account-lookup --input examples/input.json --host dist/host.js --trust-host --format json\n\`\`\`\n\nTrusted host code executes with your local process authority. The explicit --host and --trust-host options select and acknowledge that code. This starter is in-memory. For restart-safe Approvals, pass createAAO({ durability: { store: createFileDurabilityStore({ root }) } }) and declare durability.store in aao.project.json.\n`,
  "src/host.ts": `import { createAAO, defineGovernance, defineTool } from "@aao/framework";\n\n// DEMONSTRATION IDENTITY ONLY. A real host must attest the authenticated actor.\nconst governance = defineGovernance({\n  actors: [{ id: "demo.analyst", type: "user" }],\n  roles: [{ id: "analyst", version: "1.0.0", permissionClasses: ["read_only"] }],\n  bindings: [{ id: "demo.binding", actorId: "demo.analyst", roleId: "analyst", status: "active" }],\n  policies: [],\n});\n\nconst lookup = defineTool({\n  spec: { schemaVersion: 1, id: "demo.account.lookup", version: "1.0.0", name: "Lookup account",\n    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },\n    outputSchema: { type: "object", properties: { matches: { type: "array", items: { type: "string" } } }, required: ["matches"] },\n    permissionClasses: ["read_only"] },\n  handler: { async execute({ input }) {\n    const query = (input as { query: string }).query;\n    return { ok: true, output: { matches: [\`\${query} Demo Account\`] } };\n  } },\n});\n\nexport function createProjectHost() {\n  return {\n    app: createAAO({ governance, principalForRun: () => ({ id: "demo.analyst", type: "user" }), tools: [lookup] }),\n    registrations: [{ id: "account-lookup", version: "1.0.0", source: "workflows/account-lookup.yaml" }],\n  };\n}\n`,
  "workflows/account-lookup.yaml": `schemaVersion: 1\nid: account-lookup\nversion: "1.0.0"\nname: Account lookup\nentryNodeId: lookup\nnodes:\n  - id: lookup\n    kind: tool\n    config:\n      toolRef: { id: demo.account.lookup, version: "1.0.0" }\n      inputStateKey: request\n      resultStateKey: accounts\n  - id: done\n    kind: final_output\n    config: {}\nedges:\n  - { sourceNodeId: lookup, targetNodeId: done }\n`,
  "examples/input.json": JSON.stringify({ query: "Acme" }, null, 2) + "\n",
});

const TEMPLATES: Record<string, (id: string) => Record<string, string>> = { lookup: starter, outbox: outboxStarter };

/** Generate in a private sibling stage, then expose the complete tree with one rename. */
export function initProject(cwd: string, name: string, template = "lookup"): CliResult {
  if (!Object.hasOwn(TEMPLATES, template)) throw new CliError("AAO_CLI_INVALID_OPTION", `--template must be ${Object.keys(TEMPLATES).join(" or ")}`);
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) || name.length > 80 || basename(name) !== name) throw new CliError("AAO_CLI_INVALID_OPTION", "project name must be a lowercase safe identifier");
  const destination = resolve(cwd, name);
  try { lstatSync(destination); throw new CliError("AAO_CLI_INVALID_OPTION", "destination already exists; choose a new project name"); }
  catch (error) { if (error instanceof CliError) throw error; if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new CliError("AAO_CLI_INVALID_OPTION", "cannot inspect destination safely"); }
  const stage = mkdtempSync(join(dirname(destination), `.aao-init-${name}-`));
  let reserved = false;
  try {
    for (const [file, content] of Object.entries(TEMPLATES[template]!(name))) {
      const target = join(stage, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { flag: "wx", mode: 0o600 });
    }
    mkdirSync(destination);
    reserved = true;
    renameSync(stage, destination);
  } catch {
    rmSync(stage, { recursive: true, force: true });
    if (reserved) { try { rmdirSync(destination); } catch { /* Concurrent content is never removed. */ } }
    throw new CliError("AAO_CLI_INTERNAL_ERROR", "project generation failed; no destination was published");
  }
  return { exitCode: 0, stdout: `Created ${name}. Install its declared dependencies explicitly, then run npm run build and aao doctor.\n`, stderr: "" };
}
