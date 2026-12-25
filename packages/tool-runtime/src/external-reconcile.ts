import type { ExternalActionRecord, JsonValue } from "@aao/contracts";
import { isExternalConfirmationEvidence } from "./external-gate.js";
import { resolveToolBinding, type ToolRegistry } from "./registry.js";

export type ExternalReconciliation = { status: "applied"; evidence: Record<string, JsonValue> } | { status: "not_applied" } | { status: "indeterminate" };

const INDETERMINATE: ExternalReconciliation = Object.freeze({ status: "indeterminate" });

/**
 * Asks the registered Tool to read back an external write whose outcome is
 * unknown (ADR-049). It never writes and never records anything. A missing
 * check, a thrown error, or evidence that does not match the Tool's output
 * schema is `indeterminate`, so the write stays blocked.
 */
export async function reconcileExternalAction(params: { tools: ToolRegistry; record: ExternalActionRecord; signal?: AbortSignal }): Promise<ExternalReconciliation> {
  const { proposal, toolExecutionId } = params.record;
  const tool = resolveToolBinding(params.tools, proposal.toolRef);
  if (tool?.handler.reconcile === undefined || tool.external?.operation !== proposal.operation || tool.external.targetSystem !== proposal.target.system) return INDETERMINATE;
  try {
    const input = JSON.parse(JSON.stringify(proposal)) as JsonValue;
    if (!tool.inputSchema.validate(input).ok) return INDETERMINATE;
    const result = await tool.handler.reconcile({ toolExecutionId, tool: { ...proposal.toolRef }, input, ...(params.signal ? { signal: params.signal } : {}) });
    if (result?.status === "not_applied") return { status: "not_applied" };
    if (result?.status !== "applied" || !isExternalConfirmationEvidence(result.output) || !tool.outputSchema.validate(result.output).ok) return INDETERMINATE;
    return { status: "applied", evidence: JSON.parse(JSON.stringify(result.output)) as Record<string, JsonValue> };
  } catch {
    return INDETERMINATE;
  }
}
