import type { StudioWorkflow, StudioWorkflowNode } from "./api";

export type GraphMode = "architecture" | "execution" | "governance";

export type ExecutionDisplay =
  | "planned"
  | "not_observed"
  | "executed"
  | "waiting"
  | "failed"
  | "unresolved"
  | "evidence_unavailable";

export interface NodeOverlay {
  status?: string;
  planned?: boolean;
  executed?: boolean;
  unresolved?: boolean;
  waiting?: boolean;
  evidenceUnavailable?: boolean;
}

export interface TraversalEvidence {
  /** Canonical source→target pairs only. Never inferred from co-execution. */
  readonly observed: ReadonlySet<string>;
}

export const MODE_LABEL: Record<GraphMode, string> = {
  architecture: "Architecture",
  execution: "Execution",
  governance: "Governance",
};

const PURPOSE: Record<string, string> = {
  model: "Bounded model call. The model may propose; it cannot authorize side effects.",
  agent: "Bounded agent step inside the compiled plan.",
  deterministic: "Host-owned deterministic step. No model authority.",
  tool: "Governed Tool invocation after Authorization.",
  approval: "Human Approval waitpoint bound to an exact proposal fingerprint.",
  final_output: "Terminal output. No further side effects.",
};

export function nodePurpose(node: StudioWorkflowNode): string {
  return PURPOSE[node.kind] ?? "Compiled workflow node. Inspection does not invent a business phase from the identifier.";
}

/**
 * Presentation grouping from canonical kind and permission classes only.
 * Never from node names.
 */
export function responsibilityGroup(node: StudioWorkflowNode, entryNodeId: string): string | undefined {
  if (node.kind === "approval") return "Governance";
  if (node.kind === "model" || node.kind === "agent") return "Model reasoning";
  if (node.kind === "final_output") return "Verification and output";
  if (node.kind === "tool") {
    const classes = node.permissionClasses ?? [];
    if (classes.includes("external_side_effect")) return "External execution";
    if (classes.includes("read_only") || classes.length === 0) return "Information retrieval";
    return "External execution";
  }
  if (node.kind === "deterministic") {
    return node.id === entryNodeId ? "Intake" : "Deterministic validation";
  }
  return undefined;
}

export function executionDisplay(overlay: NodeOverlay | undefined, mode: GraphMode): ExecutionDisplay {
  if (mode === "architecture") return "planned";
  if (!overlay) return mode === "execution" ? "not_observed" : "planned";
  if (overlay.evidenceUnavailable) return "evidence_unavailable";
  if (overlay.unresolved) return "unresolved";
  if (overlay.waiting) return "waiting";
  const status = (overlay.status ?? "").toLowerCase();
  if (overlay.executed === true && /fail|error|reject/.test(status)) return "failed";
  if (overlay.executed === true) return "executed";
  if (overlay.planned === false) return "not_observed";
  return "planned";
}

export function edgeKey(sourceNodeId: string, targetNodeId: string): string {
  return `${sourceNodeId}\u0000${targetNodeId}`;
}

export function isObservedTransition(
  sourceNodeId: string,
  targetNodeId: string,
  evidence: TraversalEvidence | undefined,
): boolean {
  return evidence?.observed.has(edgeKey(sourceNodeId, targetNodeId)) === true;
}

export function neighbors(workflow: StudioWorkflow, nodeId: string): { upstream: string[]; downstream: string[] } {
  const upstream: string[] = [];
  const downstream: string[] = [];
  for (const edge of workflow.edges) {
    if (edge.targetNodeId === nodeId && workflow.nodes.some((node) => node.id === edge.sourceNodeId)) {
      upstream.push(edge.sourceNodeId);
    }
    if (edge.sourceNodeId === nodeId && workflow.nodes.some((node) => node.id === edge.targetNodeId)) {
      downstream.push(edge.targetNodeId);
    }
  }
  upstream.sort((a, b) => a.localeCompare(b));
  downstream.sort((a, b) => a.localeCompare(b));
  return { upstream, downstream };
}
