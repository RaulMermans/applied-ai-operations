import type { StudioWorkflow } from "./api";

export interface GraphPoint {
  x: number;
  y: number;
}

export interface NodeOverlay {
  status?: string;
  planned?: boolean;
  executed?: boolean;
}

const NODE_W = 176;
const NODE_H = 64;
const COL_W = 208;
const ROW_H = 92;

/**
 * Bounded topological layout. Each node is enqueued at most once (Kahn).
 * Converging branches share a rank; leftover cyclic nodes sit after the last rank.
 */
export function layoutGraph(workflow: StudioWorkflow): Map<string, GraphPoint> {
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of workflow.nodes) {
    incoming.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of workflow.edges) {
    if (!incoming.has(edge.targetNodeId) || !outgoing.has(edge.sourceNodeId)) continue;
    incoming.set(edge.targetNodeId, (incoming.get(edge.targetNodeId) ?? 0) + 1);
    outgoing.get(edge.sourceNodeId)!.push(edge.targetNodeId);
  }
  const ranks = new Map<string, number>();
  const queue: string[] = [];
  for (const node of workflow.nodes) {
    if ((incoming.get(node.id) ?? 0) === 0) queue.push(node.id);
  }
  if (queue[0] !== workflow.entryNodeId && queue.includes(workflow.entryNodeId)) {
    queue.splice(queue.indexOf(workflow.entryNodeId), 1);
    queue.unshift(workflow.entryNodeId);
  }
  let visited = 0;
  const remaining = new Map(incoming);
  while (queue.length > 0 && visited <= workflow.nodes.length) {
    const id = queue.shift()!;
    if (ranks.has(id)) continue;
    const parents = workflow.edges.filter((edge) => edge.targetNodeId === id).map((edge) => ranks.get(edge.sourceNodeId) ?? 0);
    ranks.set(id, parents.length === 0 ? 0 : Math.max(...parents) + 1);
    visited += 1;
    for (const target of outgoing.get(id) ?? []) {
      const next = (remaining.get(target) ?? 1) - 1;
      remaining.set(target, next);
      if (next === 0) queue.push(target);
    }
  }
  const maxRank = Math.max(0, ...ranks.values());
  for (const node of workflow.nodes) {
    if (!ranks.has(node.id)) ranks.set(node.id, maxRank + 1);
  }
  const positions = new Map<string, GraphPoint>();
  const buckets = new Map<number, number>();
  const ordered = [...workflow.nodes].sort((a, b) => (ranks.get(a.id) ?? 0) - (ranks.get(b.id) ?? 0) || a.id.localeCompare(b.id));
  for (const node of ordered) {
    const rank = ranks.get(node.id) ?? 0;
    const stack = buckets.get(rank) ?? 0;
    buckets.set(rank, stack + 1);
    const wrap = 4;
    const col = rank % wrap;
    const band = Math.floor(rank / wrap);
    positions.set(node.id, { x: 28 + col * COL_W, y: 36 + band * (ROW_H * 2) + stack * ROW_H });
  }
  return positions;
}

export const GRAPH_NODE = { width: NODE_W, height: NODE_H };
