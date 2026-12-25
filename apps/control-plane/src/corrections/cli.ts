import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ConfigValidationError, type EnvRecord } from "@aao/config";
import { CorrectionError, correctionEvaluation, createEvaluatorRegistry, deterministicGraders, evaluate, proposalEvidence } from "@aao/evaluation";
import { exportCorrections } from "./export.js";
import { openCorrectionSource } from "./source.js";

export const USAGE = `Turns what reviewers corrected into regression cases (ADR-053).

  aao-corrections export --workflow <id> [--project <dir>] [--tenant <id>] [--run <id>] [--out <dir>]
      Writes one redacted JSON file per edited or refused proposal.
      Read each file before you commit anything from it.
  aao-corrections check --case <file> --run <id> [--project <dir>] [--tenant <id>]
      Judges the proposal of another Run against one correction,
      for example after a change of the prompt or the model.

  --project  the project folder (default: this folder)
  --tenant   required with a database
  --out      default: <project>/.aao/corrections. Git ignores this folder.`;

class UsageError extends Error {}

/** Creates the folder with a rule that keeps Git away from it. It never adds that rule to a folder that someone else uses. */
function openOutput(folder: string): void {
  const ignore = join(folder, ".gitignore");
  if (existsSync(ignore) && readFileSync(ignore, "utf8").trim() === "*") return;
  if (existsSync(folder) && readdirSync(folder).length > 0) throw new UsageError("--out must be a new or empty folder, or one that this command made.");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(ignore, "*\n");
}

export async function runCorrections(args: readonly string[], env: EnvRecord, cwd: string): Promise<{ exitCode: number; output: string }> {
  const [command, ...rest] = args;
  if (command === undefined || command === "--help") return { exitCode: command ? 0 : 2, output: USAGE };
  try {
    if (command !== "export" && command !== "check") throw new UsageError(`Unknown command: ${command}`);
    const text = { type: "string" } as const;
    const { values } = parseArgs({ args: [...rest], options: { workflow: text, project: text, tenant: text, run: text, out: text, case: text } });
    const root = resolve(cwd, values.project ?? ".");
    const open = () => openCorrectionSource({ root, env, ...(values.tenant !== undefined ? { tenantId: values.tenant } : {}) });

    if (command === "check") {
      if (!values.case || !values.run) throw new UsageError("check needs --case <file> and --run <id>.");
      const { definition } = correctionEvaluation(JSON.parse(readFileSync(resolve(cwd, values.case), "utf8")));
      const { source, close } = await open();
      try {
        const detail = await source.studio.run(values.run);
        const [workflowId] = definition.name.split(":");
        if (!detail || detail.summary.workflowId !== workflowId) throw new UsageError("The Run does not exist here, or it belongs to another Workflow.");
        const { runId, workflowVersion } = detail.summary;
        const result = await evaluate({ definition, mode: "OFFLINE", registry: createEvaluatorRegistry(deterministicGraders()), evidence: proposalEvidence({ runId, workflowId, workflowVersion, status: detail.durable?.status ?? "RUNNING" }, detail.outbox?.[0]?.proposed) });
        return { exitCode: result.status === "passed" ? 0 : 1, output: JSON.stringify({ caseId: definition.id, runId, status: result.status, checks: result.assertions.map(({ id, status: outcome, reasonCode }) => ({ id, status: outcome, ...(reasonCode ? { reasonCode } : {}) })) }, null, 2) };
      } finally { await close(); }
    }

    if (!values.workflow) throw new UsageError("export needs --workflow <id>. One call exports one Workflow.");
    const { source, close } = await open();
    try {
      const { exported, refused } = await exportCorrections(source, { workflowId: values.workflow, ...(values.run ? { runId: values.run } : {}) });
      const folder = resolve(cwd, values.out ?? join(root, ".aao/corrections"));
      if (exported.length > 0) openOutput(folder);
      const files = exported.map(({ runId, correction }) => {
        const file = join(folder, `${correction.caseId}.json`);
        writeFileSync(file, `${JSON.stringify(correction, null, 2)}\n`, { mode: 0o600 });
        return { file, runId, decision: correction.decision, redactions: correction.redactions };
      });
      // A decision that differs from its Audit entry is a reason to look, so the command does not end well.
      return { exitCode: refused.some((item) => item.code === "CORRECTION_EVIDENCE_MISMATCH") ? 1 : 0, output: JSON.stringify({ workflowId: values.workflow, ...(values.tenant ? { tenantId: values.tenant } : {}), exported: files, refused, next: files.length > 0 ? "Read each file. Redaction finds known forms only. In the AAO repository, add a case with: pnpm corrections:add <file>" : "There is nothing to add." }, null, 2) };
    } finally { await close(); }
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    // Our own messages name a setting and never a value. Any other error shows its code only.
    const message = error instanceof UsageError || error instanceof ConfigValidationError ? error.message
      : error instanceof CorrectionError ? `The case is not usable: ${error.code}`
        : typeof code === "string" && code.startsWith("ERR_PARSE_ARGS") ? (error as Error).message : `The records could not be read${typeof code === "string" ? ` (${code})` : ""}.`;
    return { exitCode: 2, output: message };
  }
}
