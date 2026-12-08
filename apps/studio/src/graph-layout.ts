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

export type GraphOrientation = "horizontal" | "vertical";
export type GraphComposition = "ranked" | "wrapped";

export interface LayoutViewport {
  width: number;
  height: number;
}

export interface LayoutOptions {
  viewport?: LayoutViewport;
  orientation?: "auto" | GraphOrientation;
}

export interface GraphLayout {
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  groups: LaidOutGroup[];
  width: number;
  height: number;
  orientation: GraphOrientation;
  composition: GraphComposition;
}

export const DEFAULT_VIEWPORT: LayoutViewport = { width: 960, height: 400 };

const MIN_W = 168;
const MAX_W = 228;
const NODE_H = 78;
const RANK_GAP = 44;
const LANE_GAP = 28;
const PAD = 28;
const CHAR = 7.1;
const MAX_ITERS = 4;
const CORNER = 9;

export function humanNodeLabel(node: Pick<StudioWorkflowNode, "id" | "name">): string {
  const raw = node.name?.trim();
  const source = raw && raw.length > 0 ? raw : node.id;
  if (source === node.id || /^[a-z0-9]+(?:[_-][a-z0-9]+)+$/i.test(source)) {
    return source
      .split(/[_-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ");
  }
  return source;
}

function measure(node: StudioWorkflowNode): { width: number; height: number; label: string } {
  const label = humanNodeLabel(node);
  const kind = node.kind.replaceAll("_", " ");
  const width = Math.min(MAX_W, Math.max(MIN_W, 36 + CHAR * Math.max(label.length, kind.length + 4)));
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

export function segmentIntersectsRect(
  a: GraphPoint,
  b: GraphPoint,
  rect: { x: number; y: number; width: number; height: number },
  inset = 3,
): boolean {
  const x1 = rect.x + inset;
  const y1 = rect.y + inset;
  const x2 = rect.x + rect.width - inset;
  const y2 = rect.y + rect.height - inset;
  if (x2 <= x1 || y2 <= y1) return false;
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  const eps = 0.5;
  if (Math.abs(a.y - b.y) <= eps) {
    return a.y > y1 && a.y < y2 && maxX > x1 && minX < x2;
  }
  if (Math.abs(a.x - b.x) <= eps) {
    return a.x > x1 && a.x < x2 && maxY > y1 && minY < y2;
  }
  return false;
}

export function polylineHitsNodes(
  points: GraphPoint[],
  nodes: ReadonlyArray<Pick<LaidOutNode, "id" | "x" | "y" | "width" | "height">>,
  ignoreIds: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    for (const node of nodes) {
      if (ignoreIds.has(node.id)) continue;
      if (segmentIntersectsRect(a, b, node)) return true;
    }
  }
  return false;
}

export function channelOccupiesNode(
  x: number,
  nodes: ReadonlyArray<Pick<LaidOutNode, "x" | "width">>,
): boolean {
  return nodes.some((node) => x > node.x + 2 && x < node.x + node.width - 2);
}

function clampChannel(preferred: number, min: number, max: number): number {
  if (max <= min) return (min + max) / 2;
  return Math.min(max, Math.max(min, preferred));
}

function exitPoint(from: LaidOutNode, to: LaidOutNode, orientation: GraphOrientation, composition: GraphComposition): GraphPoint {
  if (composition === "wrapped" || orientation === "horizontal") {
    if (to.x >= from.x + from.width - 8) return { x: from.x + from.width, y: from.y + from.height / 2 };
    if (to.x + to.width <= from.x + 8) return { x: from.x, y: from.y + from.height / 2 };
    if (to.y >= from.y + from.height - 8) return { x: from.x + from.width / 2, y: from.y + from.height };
    return { x: from.x + from.width / 2, y: from.y };
  }
  if (to.y >= from.y) return { x: from.x + from.width / 2, y: from.y + from.height };
  return { x: from.x + from.width / 2, y: from.y };
}

function entryPoint(from: LaidOutNode, to: LaidOutNode, orientation: GraphOrientation, composition: GraphComposition): GraphPoint {
  if (composition === "wrapped" || orientation === "horizontal") {
    if (to.x >= from.x + from.width - 8) return { x: to.x, y: to.y + to.height / 2 };
    if (to.x + to.width <= from.x + 8) return { x: to.x + to.width, y: to.y + to.height / 2 };
    if (to.y >= from.y + from.height - 8) return { x: to.x + to.width / 2, y: to.y };
    return { x: to.x + to.width / 2, y: to.y + to.height };
  }
  if (to.y >= from.y) return { x: to.x + to.width / 2, y: to.y };
  return { x: to.x + to.width / 2, y: to.y + to.height };
}

function detourY(from: LaidOutNode, to: LaidOutNode, others: LaidOutNode[], slot: number, preferBelow: boolean): number {
  const left = Math.min(from.x, to.x);
  const right = Math.max(from.x + from.width, to.x + to.width);
  const band = others.filter((node) => node.x < right && node.x + node.width > left);
  if (preferBelow) {
    const bottom = Math.max(from.y + from.height, to.y + to.height, ...band.map((node) => node.y + node.height), 0);
    return bottom + 18 + slot * 8;
  }
  const top = Math.min(from.y, to.y, ...band.map((node) => node.y));
  return top - 18 - slot * 8;
}

function detourX(from: LaidOutNode, to: LaidOutNode, others: LaidOutNode[], slot: number, preferRight: boolean): number {
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y + from.height, to.y + to.height);
  const band = others.filter((node) => node.y < bottom && node.y + node.height > top);
  if (preferRight) {
    const right = Math.max(from.x + from.width, to.x + to.width, ...band.map((node) => node.x + node.width), 0);
    return right + 18 + slot * 8;
  }
  const left = Math.min(from.x, to.x, ...band.map((node) => node.x));
  return left - 18 - slot * 8;
}

function route(
  from: LaidOutNode,
  to: LaidOutNode,
  others: LaidOutNode[],
  slot: number,
  orientation: GraphOrientation,
  composition: GraphComposition,
  channel: number,
): GraphPoint[] {
  const start = exitPoint(from, to, orientation, composition);
  const end = entryPoint(from, to, orientation, composition);
  const ignore = new Set([from.id, to.id]);
  const sameLane = Math.abs(from.y - to.y) < 8;
  const sameColumn = Math.abs(from.x - to.x) < 8;
  const adjacentRank = Math.abs(to.rank - from.rank) === 1;

  const tryPath = (points: GraphPoint[]): GraphPoint[] | undefined => {
    const cleaned = points.filter((point, index) => {
      if (index === 0) return true;
      const prev = points[index - 1]!;
      return Math.hypot(point.x - prev.x, point.y - prev.y) > 0.5;
    });
    return polylineHitsNodes(cleaned, others, ignore) ? undefined : cleaned;
  };

  if (orientation === "horizontal" && composition === "ranked" && adjacentRank) {
    const low = from.x + from.width + 6;
    const high = to.x - 6;
    const x = clampChannel(channel + slot * 6, Math.min(low, high) + 2, Math.max(low, high) - 2);
    const simple = tryPath([start, { x, y: start.y }, { x, y: end.y }, end]);
    if (simple && !channelOccupiesNode(x, others.filter((node) => !ignore.has(node.id)))) return simple;
  }

  if (orientation === "vertical" && composition === "ranked" && adjacentRank) {
    const y = clampChannel(channel + slot * 6, from.y + from.height + 6, to.y - 6);
    const simple = tryPath([start, { x: start.x, y }, { x: end.x, y }, end]);
    if (simple) return simple;
  }

  if (composition === "wrapped" && sameLane && to.x > from.x) {
    const x = clampChannel(from.x + from.width + RANK_GAP / 2 + slot * 6, from.x + from.width + 6, to.x - 6);
    const simple = tryPath([start, { x, y: start.y }, { x, y: end.y }, end]);
    if (simple && !channelOccupiesNode(x, others.filter((node) => node.id !== from.id && node.id !== to.id))) return simple;
  }

  if (composition === "wrapped" && sameColumn && to.y > from.y) {
    const y = clampChannel(from.y + from.height + RANK_GAP / 2 + slot * 6, from.y + from.height + 6, to.y - 6);
    const simple = tryPath([start, { x: start.x, y }, { x: end.x, y }, end]);
    if (simple) return simple;
  }

  const below = detourY(from, to, others.filter((node) => !ignore.has(node.id)), slot, true);
  const aroundBelow = tryPath([
    start,
    { x: start.x + (start.x < end.x ? 10 : -10), y: start.y },
    { x: start.x + (start.x < end.x ? 10 : -10), y: below },
    { x: end.x - (start.x < end.x ? 10 : -10), y: below },
    { x: end.x - (start.x < end.x ? 10 : -10), y: end.y },
    end,
  ]);
  if (aroundBelow) return aroundBelow;

  const above = detourY(from, to, others.filter((node) => !ignore.has(node.id)), slot, false);
  const aroundAbove = tryPath([
    start,
    { x: start.x + (start.x < end.x ? 10 : -10), y: start.y },
    { x: start.x + (start.x < end.x ? 10 : -10), y: above },
    { x: end.x - (start.x < end.x ? 10 : -10), y: above },
    { x: end.x - (start.x < end.x ? 10 : -10), y: end.y },
    end,
  ]);
  if (aroundAbove) return aroundAbove;

  const right = detourX(from, to, others.filter((node) => !ignore.has(node.id)), slot, true);
  const aroundRight = tryPath([
    start,
    { x: right, y: start.y },
    { x: right, y: end.y },
    end,
  ]);
  if (aroundRight) return aroundRight;

  return [start, { x: start.x, y: below }, { x: end.x, y: below }, end];
}

function containScale(width: number, height: number, box: LayoutViewport, padding = 24): number {
  if (box.width <= 0 || box.height <= 0 || width <= 0 || height <= 0) return 1;
  return Math.min((box.width - padding) / width, (box.height - padding) / height);
}

function widthColumnBudget(viewport: LayoutViewport): number {
  return Math.max(2, Math.floor((viewport.width - PAD * 2 + RANK_GAP) / (MIN_W + RANK_GAP)));
}

function wrapColumnCount(rankCount: number, viewport: LayoutViewport): number {
  const colBudget = widthColumnBudget(viewport);
  const rowPitch = NODE_H + RANK_GAP + 10;
  const usableH = Math.max(rowPitch, viewport.height - 64);
  const targetRows = Math.min(3, Math.max(2, Math.round(usableH / rowPitch)));
  const cols = Math.ceil(rankCount / targetRows);
  return Math.min(colBudget, Math.max(3, cols));
}

export function chooseComposition(
  rankCount: number,
  maxLane: number,
  viewport: LayoutViewport,
  forced?: "auto" | GraphOrientation,
): { orientation: GraphOrientation; composition: GraphComposition; wrapColumns: number } {
  if (forced === "vertical") return { orientation: "vertical", composition: "ranked", wrapColumns: 1 };
  if (forced === "horizontal") {
    const widthBudget = widthColumnBudget(viewport);
    if (maxLane === 1 && rankCount > widthBudget) {
      return { orientation: "horizontal", composition: "wrapped", wrapColumns: wrapColumnCount(rankCount, viewport) };
    }
    return { orientation: "horizontal", composition: "ranked", wrapColumns: rankCount };
  }
  if (maxLane > 1) {
    const horizontalW = rankCount * (MIN_W + RANK_GAP) + PAD * 2;
    const horizontalH = maxLane * (NODE_H + LANE_GAP) + PAD * 2;
    const verticalW = maxLane * (MIN_W + LANE_GAP) + PAD * 2;
    const verticalH = rankCount * (NODE_H + RANK_GAP) + PAD * 2;
    const hScale = containScale(horizontalW, horizontalH, viewport);
    const vScale = containScale(verticalW, verticalH, viewport);
    if (vScale > hScale * 1.08) return { orientation: "vertical", composition: "ranked", wrapColumns: 1 };
    return { orientation: "horizontal", composition: "ranked", wrapColumns: rankCount };
  }
  const widthBudget = widthColumnBudget(viewport);
  if (rankCount <= widthBudget) return { orientation: "horizontal", composition: "ranked", wrapColumns: rankCount };
  const cols = wrapColumnCount(rankCount, viewport);
  if (viewport.height > viewport.width * 1.15 && rankCount <= 6) {
    return { orientation: "vertical", composition: "ranked", wrapColumns: 1 };
  }
  return { orientation: "horizontal", composition: "wrapped", wrapColumns: cols };
}

export function fitViewTransform(
  layout: Pick<GraphLayout, "width" | "height">,
  box: LayoutViewport,
  options?: { maxScale?: number; padding?: number },
): { x: number; y: number; scale: number } {
  const padding = options?.padding ?? 20;
  const maxScale = options?.maxScale ?? 1.15;
  const usableW = Math.max(1, box.width - padding * 2);
  const usableH = Math.max(1, box.height - padding * 2);
  const scale = Math.min(maxScale, usableW / Math.max(1, layout.width), usableH / Math.max(1, layout.height));
  return {
    x: (box.width - layout.width * scale) / 2,
    y: (box.height - layout.height * scale) / 2,
    scale,
  };
}

export function centerNodeTransform(
  node: Pick<LaidOutNode, "x" | "y" | "width" | "height">,
  box: LayoutViewport,
  scale: number,
): { x: number; y: number; scale: number } {
  return {
    x: box.width / 2 - (node.x + node.width / 2) * scale,
    y: box.height / 2 - (node.y + node.height / 2) * scale,
    scale,
  };
}

export function layoutGraph(workflow: StudioWorkflow, options: LayoutOptions = {}): GraphLayout {
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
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
  const maxLane = Math.max(1, ...rankCount.values());
  const choice = chooseComposition(rankIds.length, maxLane, viewport, options.orientation);
  const colW = Math.max(MIN_W, ...rankWidth.values());
  const rowH = Math.max(NODE_H, ...rankHeight.values());
  const rankX = new Map<number, number>();
  let cursor = PAD;
  for (const id of rankIds) {
    rankX.set(id, cursor);
    cursor += (rankWidth.get(id) ?? MIN_W) + RANK_GAP;
  }

  const placed: LaidOutNode[] = workflow.nodes.map((node) => {
    const rank = ranks.get(node.id) ?? 0;
    const lane = lanes.get(node.id) ?? 0;
    const size = measured.get(node.id)!;
    let x = PAD;
    let y = PAD + 22 + lane * (rowH + LANE_GAP);
    if (choice.orientation === "vertical" && choice.composition === "ranked") {
      x = PAD + lane * (colW + LANE_GAP) + (colW - size.width) / 2;
      y = PAD + 22 + rank * (rowH + RANK_GAP);
    } else if (choice.composition === "wrapped") {
      const cols = Math.max(1, choice.wrapColumns);
      const row = Math.floor(rank / cols);
      const colInRow = rank % cols;
      const snake = row % 2 === 1;
      const col = snake ? cols - 1 - colInRow : colInRow;
      x = PAD + col * (colW + RANK_GAP) + (colW - size.width) / 2;
      y = PAD + 22 + row * (rowH + RANK_GAP + 10);
    } else {
      x = rankX.get(rank) ?? PAD;
      y = PAD + 22 + lane * (rowH + LANE_GAP);
    }
    return {
      id: node.id,
      x,
      y,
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
    const key = `${Math.min(from.rank, to.rank)}:${Math.round((from.y + to.y) / 16)}:${Math.round((from.x + to.x) / 16)}`;
    const slot = channelUse.get(key) ?? 0;
    channelUse.set(key, slot + 1);
    const channel = choice.orientation === "vertical"
      ? from.y + from.height + RANK_GAP / 2
      : from.x + from.width + RANK_GAP / 2;
    laidEdges.push({
      sourceNodeId: edge.sourceNodeId,
      targetNodeId: edge.targetNodeId,
      conditional: edge.conditional,
      points: route(from, to, placed, slot, choice.orientation, choice.composition, channel),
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
    const minY = Math.min(...members.map((item) => item.y)) - 20;
    const maxX = Math.max(...members.map((item) => item.x + item.width)) + 12;
    const maxY = Math.max(...members.map((item) => item.y + item.height)) + 12;
    const outsider = placed.some((node) => node.group !== label && node.x < maxX && node.x + node.width > minX && node.y < maxY && node.y + node.height > minY);
    if (outsider) continue;
    groups.push({ id: label, label, x: minX, y: minY, width: maxX - minX, height: maxY - minY });
  }
  const width = Math.max(480, ...placed.map((node) => node.x + node.width + PAD), ...laidEdges.flatMap((edge) => edge.points.map((point) => point.x + PAD)));
  const height = Math.max(220, ...placed.map((node) => node.y + node.height + PAD), ...laidEdges.flatMap((edge) => edge.points.map((point) => point.y + PAD)));
  return {
    nodes: placed.sort((a, b) => a.rank - b.rank || a.lane - b.lane || a.id.localeCompare(b.id)),
    edges: laidEdges,
    groups,
    width: Math.ceil(width),
    height: Math.ceil(height),
    orientation: choice.orientation,
    composition: choice.composition,
  };
}

export function edgePath(points: GraphPoint[]): string {
  return roundedOrthogonal(points);
}

export { NODE_H as GRAPH_NODE_HEIGHT };
