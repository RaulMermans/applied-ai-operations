import type { StudioWorkflow, StudioWorkflowNode } from "./api";
import { responsibilityGroup } from "./graph-semantics";

export interface GraphPoint {
  x: number;
  y: number;
}

export interface LaidOutNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rank: number;
  lane: number;
  group?: string;
  label: string;
  kind: string;
}

export interface LaidOutEdge {
  sourceNodeId: string;
  targetNodeId: string;
  conditional: boolean;
  points: GraphPoint[];
}

export interface LaidOutGroup {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GraphLayout {
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  groups: LaidOutGroup[];
  width: number;
  height: number;
}

const MIN_W = 188;
const MAX_W = 252;
const NODE_H = 74;
const RANK_GAP = 56;
const LANE_GAP = 36;
const PAD = 36;
const CHAR = 7.2;
const MAX_ITERS = 4;
const CORNER = 10;

function measure(node: StudioWorkflowNode): { width: number; height: number; label: string } {
  const label = node.name?.trim() || node.id;
  const kind = node.kind.replaceAll("_", " ");
  const width = Math.min(MAX_W, Math.max(MIN_W, 28 + CHAR * Math.max(label.length, kind.length + 8)));
  return { width, height: NODE_H, label };
}

function adjacency(workflow: StudioWorkflow): {
  incoming: Map<string, string[]>;
  outgoing: Map<string, string[]>;
} {
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const node of workflow.nodes) {
    incoming.set(node.id, []);
    outgoing.set(node.id, []);
  }
  const seen = new Set<string>();
  for (const edge of workflow.edges) {
    const key = `${edge.sourceNodeId}->${edge.targetNodeId}`;
    if (seen.has(key)) continue;
    if (!incoming.has(edge.targetNodeId) || !outgoing.has(edge.sourceNodeId)) continue;
    seen.add(key);
    incoming.get(edge.targetNodeId)!.push(edge.sourceNodeId);
    outgoing.get(edge.sourceNodeId)!.push(edge.targetNodeId);
  }
  for (const list of incoming.values()) list.sort((a, b) => a.localeCompare(b));
  for (const list of outgoing.values()) list.sort((a, b) => a.localeCompare(b));
  return { incoming, outgoing };
}

function longestPathRanks(workflow: StudioWorkflow, incoming: Map<string, string[]>, outgoing: Map<string, string[]>): Map<string, number> {
  const remaining = new Map<string, number>();
  const ranks = new Map<string, number>();
  const queue: string[] = [];
  for (const node of workflow.nodes) {
    remaining.set(node.id, incoming.get(node.id)?.length ?? 0);
    if ((incoming.get(node.id)?.length ?? 0) === 0) queue.push(node.id);
  }
  queue.sort((a, b) => (a === workflow.entryNodeId ? -1 : b === workflow.entryNodeId ? 1 : a.localeCompare(b)));
  if (queue.includes(workflow.entryNodeId) && queue[0] !== workflow.entryNodeId) {
    queue.splice(queue.indexOf(workflow.entryNodeId), 1);
    queue.unshift(workflow.entryNodeId);
  }
  let visited = 0;
  const limit = workflow.nodes.length + 1;
  while (queue.length > 0 && visited < limit) {
    const id = queue.shift()!;
    if (ranks.has(id)) continue;
    const parents = incoming.get(id) ?? [];
    const parentRanks = parents.map((parent) => ranks.get(parent)).filter((value): value is number => value !== undefined);
    ranks.set(id, parentRanks.length === 0 ? 0 : Math.max(...parentRanks) + 1);
    visited += 1;
    const ready: string[] = [];
    for (const target of outgoing.get(id) ?? []) {
      const next = (remaining.get(target) ?? 1) - 1;
      remaining.set(target, next);
      if (next === 0) ready.push(target);
    }
    ready.sort((a, b) => a.localeCompare(b));
    queue.push(...ready);
  }
  const maxRank = Math.max(0, ...ranks.values());
  for (const id of workflow.nodes.map((node) => node.id).sort((a, b) => a.localeCompare(b))) {
    if (!ranks.has(id)) ranks.set(id, maxRank + 1);
  }
  return ranks;
}

function orderLanes(
  workflow: StudioWorkflow,
  ranks: Map<string, number>,
  incoming: Map<string, string[]>,
  outgoing: Map<string, string[]>,
): Map<string, number> {
  const byRank = new Map<number, string[]>();
  for (const node of workflow.nodes) {
    const rank = ranks.get(node.id) ?? 0;
    const bucket = byRank.get(rank) ?? [];
    bucket.push(node.id);
    byRank.set(rank, bucket);
  }
  for (const bucket of byRank.values()) bucket.sort((a, b) => a.localeCompare(b));
  const lane = new Map<string, number>();
  const assign = (rank: number) => {
    const bucket = byRank.get(rank) ?? [];
    bucket.forEach((id, index) => lane.set(id, index));
  };
  const sortedRanks = [...byRank.keys()].sort((a, b) => a - b);
  for (const rank of sortedRanks) assign(rank);
  const bary = (ids: string[], neighborsOf: (id: string) => string[]) => {
    return ids
      .map((id) => {
        const ns = neighborsOf(id).map((item) => lane.get(item)).filter((value): value is number => value !== undefined);
        const median = ns.length === 0 ? (lane.get(id) ?? 0) : ns.reduce((sum, value) => sum + value, 0) / ns.length;
        return { id, median };
      })
      .sort((a, b) => a.median - b.median || a.id.localeCompare(b.id))
      .map((item) => item.id);
  };
  for (let iter = 0; iter < MAX_ITERS; iter += 1) {
    for (const rank of sortedRanks) {
      const next = bary(byRank.get(rank) ?? [], (id) => incoming.get(id) ?? []);
      byRank.set(rank, next);
      assign(rank);
    }
    for (const rank of [...sortedRanks].reverse()) {
      const next = bary(byRank.get(rank) ?? [], (id) => outgoing.get(id) ?? []);
      byRank.set(rank, next);
      assign(rank);
    }
  }
  return lane;
}

function roundedOrthogonal(points: GraphPoint[], radius = CORNER): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1) || 1;
    const len2 = Math.hypot(dx2, dy2) || 1;
    const r = Math.min(radius, len1 / 2, len2 / 2);
    d += ` L ${curr.x - (dx1 / len1) * r} ${curr.y - (dy1 / len1) * r}`;
    d += ` Q ${curr.x} ${curr.y} ${curr.x + (dx2 / len2) * r} ${curr.y + (dy2 / len2) * r}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function route(
  from: LaidOutNode,
  to: LaidOutNode,
  channelX: number,
  slot: number,
): GraphPoint[] {
  const start = { x: from.x + from.width, y: from.y + from.height / 2 };
  const end = { x: to.x, y: to.y + to.height / 2 };
  const x = channelX + slot * 8;
  if (from.rank === to.rank) {
    const y = Math.max(from.y + from.height, to.y + to.height) + 18 + slot * 8;
    return [start, { x: start.x + 16, y: start.y }, { x: start.x + 16, y }, { x: end.x - 16, y }, { x: end.x - 16, y: end.y }, end];
  }
  return [start, { x, y: start.y }, { x, y: end.y }, end];
}

export function layoutGraph(workflow: StudioWorkflow): GraphLayout {
  const { incoming, outgoing } = adjacency(workflow);
  const ranks = longestPathRanks(workflow, incoming, outgoing);
  const lanes = orderLanes(workflow, ranks, incoming, outgoing);
  const measured = new Map(workflow.nodes.map((node) => [node.id, measure(node)] as const));
  const rankIds = [...new Set(ranks.values())].sort((a, b) => a - b);
  const rankWidth = new Map<number, number>();
  const rankHeight = new Map<number, number>();
  const rankCount = new Map<number, number>();
  for (const node of workflow.nodes) {
    const rank = ranks.get(node.id) ?? 0;
    const size = measured.get(node.id)!;
    rankWidth.set(rank, Math.max(rankWidth.get(rank) ?? MIN_W, size.width));
    rankHeight.set(rank, Math.max(rankHeight.get(rank) ?? NODE_H, size.height));
    rankCount.set(rank, (rankCount.get(rank) ?? 0) + 1);
  }
  const rankX = new Map<number, number>();
  let x = PAD;
  for (const rank of rankIds) {
    rankX.set(rank, x);
    x += (rankWidth.get(rank) ?? MIN_W) + RANK_GAP;
  }
  const placed: LaidOutNode[] = workflow.nodes.map((node) => {
    const rank = ranks.get(node.id) ?? 0;
    const lane = lanes.get(node.id) ?? 0;
    const size = measured.get(node.id)!;
    const heightStep = (rankHeight.get(rank) ?? NODE_H) + LANE_GAP;
    return {
      id: node.id,
      x: rankX.get(rank) ?? PAD,
      y: PAD + 28 + lane * heightStep,
      width: size.width,
      height: size.height,
      rank,
      lane,
      group: responsibilityGroup(node, workflow.entryNodeId),
      label: size.label,
      kind: node.kind,
    };
  });
  const byId = new Map(placed.map((node) => [node.id, node]));
  const channelUse = new Map<string, number>();
  const laidEdges: LaidOutEdge[] = [];
  const sortedEdges = [...workflow.edges].sort((a, b) => a.sourceNodeId.localeCompare(b.sourceNodeId) || a.targetNodeId.localeCompare(b.targetNodeId));
  for (const edge of sortedEdges) {
    const from = byId.get(edge.sourceNodeId);
    const to = byId.get(edge.targetNodeId);
    if (!from || !to) continue;
    const channelRank = Math.min(from.rank, to.rank);
    const channelX = (rankX.get(channelRank) ?? PAD) + (rankWidth.get(channelRank) ?? MIN_W) + RANK_GAP / 2;
    const key = `${channelRank}:${Math.round((from.y + to.y) / 16)}`;
    const slot = channelUse.get(key) ?? 0;
    channelUse.set(key, slot + 1);
    laidEdges.push({
      sourceNodeId: edge.sourceNodeId,
      targetNodeId: edge.targetNodeId,
      conditional: edge.conditional,
      points: route(from, to, channelX, slot),
    });
  }
  const groups: LaidOutGroup[] = [];
  const groupKeys = new Map<string, LaidOutNode[]>();
  for (const node of placed) {
    if (!node.group) continue;
    const list = groupKeys.get(node.group) ?? [];
    list.push(node);
    groupKeys.set(node.group, list);
  }
  for (const [label, members] of [...groupKeys.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (members.length < 2) continue;
    const minX = Math.min(...members.map((item) => item.x)) - 12;
    const minY = Math.min(...members.map((item) => item.y)) - 22;
    const maxX = Math.max(...members.map((item) => item.x + item.width)) + 12;
    const maxY = Math.max(...members.map((item) => item.y + item.height)) + 12;
    const outsider = placed.some((node) => node.group !== label && node.x < maxX && node.x + node.width > minX && node.y < maxY && node.y + node.height > minY);
    if (outsider) continue;
    groups.push({ id: label, label, x: minX, y: minY, width: maxX - minX, height: maxY - minY });
  }
  const width = Math.max(640, ...placed.map((node) => node.x + node.width + PAD), ...laidEdges.flatMap((edge) => edge.points.map((point) => point.x + PAD)));
  const height = Math.max(280, ...placed.map((node) => node.y + node.height + PAD), ...laidEdges.flatMap((edge) => edge.points.map((point) => point.y + PAD)));
  return {
    nodes: placed.sort((a, b) => a.rank - b.rank || a.lane - b.lane || a.id.localeCompare(b.id)),
    edges: laidEdges,
    groups,
    width: Math.ceil(width),
    height: Math.ceil(height),
  };
}

export function edgePath(points: GraphPoint[]): string {
  return roundedOrthogonal(points);
}

export { NODE_H as GRAPH_NODE_HEIGHT };
