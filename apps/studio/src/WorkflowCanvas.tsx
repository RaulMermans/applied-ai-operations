import { useMemo, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import type { StudioWorkflow, StudioWorkflowNode } from "./api";

export interface NodeOverlay {
  status?: string;
  planned?: boolean;
  executed?: boolean;
}

const KIND_CLASS: Record<string, string> = {
  model: "kind-model",
  deterministic: "kind-deterministic",
  tool: "kind-tool",
  approval: "kind-approval",
  final_output: "kind-final",
  agent: "kind-model",
};

const NODE_W = 176;
const NODE_H = 64;
const COL_W = 208;
const ROW_H = 92;
const COLS = 4;

function layout(workflow: StudioWorkflow): Map<string, { x: number; y: number }> {
  const incoming = new Map<string, number>();
  for (const node of workflow.nodes) incoming.set(node.id, 0);
  for (const edge of workflow.edges) incoming.set(edge.targetNodeId, (incoming.get(edge.targetNodeId) ?? 0) + 1);
  const ranks = new Map<string, number>();
  const queue = workflow.nodes.filter((node) => (incoming.get(node.id) ?? 0) === 0).map((node) => node.id);
  if (!queue.includes(workflow.entryNodeId)) queue.unshift(workflow.entryNodeId);
  while (queue.length > 0) {
    const id = queue.shift()!;
    const rank = ranks.get(id) ?? 0;
    for (const edge of workflow.edges.filter((item) => item.sourceNodeId === id)) {
      ranks.set(edge.targetNodeId, Math.max(ranks.get(edge.targetNodeId) ?? 0, rank + 1));
      queue.push(edge.targetNodeId);
    }
    if (!ranks.has(id)) ranks.set(id, rank);
  }
  const positions = new Map<string, { x: number; y: number }>();
  const columnBuckets = new Map<string, number>();
  for (const node of workflow.nodes) {
    const rank = ranks.get(node.id) ?? 0;
    const col = rank % COLS;
    const row = Math.floor(rank / COLS);
    const key = `${col}:${row}`;
    const stack = columnBuckets.get(key) ?? 0;
    columnBuckets.set(key, stack + 1);
    positions.set(node.id, { x: 28 + col * COL_W, y: 36 + row * (ROW_H * 2) + stack * ROW_H });
  }
  return positions;
}

function fitScale(width: number, height: number, box: { width: number; height: number }): number {
  if (box.width <= 0 || box.height <= 0) return 1;
  return Math.min(1.15, Math.max(0.45, Math.min(box.width / width, box.height / height)));
}

export function WorkflowCanvas({
  workflow,
  overlay,
  selectedId,
  onSelect,
}: {
  workflow: StudioWorkflow;
  overlay?: Record<string, NodeOverlay>;
  selectedId?: string;
  onSelect?: (node: StudioWorkflowNode) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 12, y: 8, scale: 1 });
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | undefined>(undefined);
  const positions = useMemo(() => layout(workflow), [workflow]);
  const width = Math.max(640, ...[...positions.values()].map((item) => item.x + NODE_W + 40));
  const height = Math.max(280, ...[...positions.values()].map((item) => item.y + NODE_H + 40));

  const fit = () => {
    const box = frame.current?.getBoundingClientRect();
    const scale = fitScale(width, height, { width: box?.width ?? 720, height: box?.height ?? 360 });
    setPan({ x: 12, y: 8, scale });
  };

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const next = Math.min(1.8, Math.max(0.45, pan.scale + (event.deltaY > 0 ? -0.08 : 0.08)));
    setPan((value) => ({ ...value, scale: next }));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("g.node")) return;
    drag.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setPan({
      ...pan,
      x: drag.current.panX + event.clientX - drag.current.x,
      y: drag.current.panY + event.clientY - drag.current.y,
    });
  };

  return (
    <div className="canvas-shell">
      <div className="canvas-toolbar">
        <button className="btn" type="button" onClick={fit}>Fit</button>
        <span className="crumb">{Math.round(pan.scale * 100)}%</span>
        <span className="crumb">Inspection graph · not an execution source</span>
      </div>
      <div
        ref={frame}
        className="canvas"
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => { drag.current = undefined; }}
        onPointerLeave={() => { drag.current = undefined; }}
      >
        <svg
          width={width}
          height={height}
          role="img"
          aria-label="Compiled workflow graph"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${pan.scale})`, transformOrigin: "0 0" }}
        >
          {workflow.edges.map((edge) => {
            const from = positions.get(edge.sourceNodeId);
            const to = positions.get(edge.targetNodeId);
            if (!from || !to) return null;
            const x1 = from.x + NODE_W;
            const y1 = from.y + NODE_H / 2;
            const x2 = to.x;
            const y2 = to.y + NODE_H / 2;
            return (
              <path
                key={`${edge.sourceNodeId}-${edge.targetNodeId}`}
                className={edge.conditional ? "edge conditional" : "edge"}
                d={`M ${x1} ${y1} C ${x1 + 36} ${y1}, ${x2 - 36} ${y2}, ${x2} ${y2}`}
              />
            );
          })}
          {workflow.nodes.map((node) => {
            const position = positions.get(node.id);
            if (!position) return null;
            const state = overlay?.[node.id];
            const selected = selectedId === node.id;
            const label = node.name ?? node.id;
            return (
              <g
                key={node.id}
                className={`node ${KIND_CLASS[node.kind] ?? "kind-deterministic"} ${selected ? "selected" : ""} ${state?.executed ? "executed" : "planned"}`}
                transform={`translate(${position.x} ${position.y})`}
                onClick={() => onSelect?.(node)}
                tabIndex={0}
                role="button"
                aria-label={`${label} ${node.kind}`}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect?.(node); }}
              >
                <rect width={NODE_W} height={NODE_H} rx="8" />
                <text x="12" y="24" className="node-id">{label.length > 22 ? `${label.slice(0, 21)}…` : label}</text>
                <text x="12" y="44" className="node-kind">
                  {node.kind}{state?.executed ? " · observed" : " · planned"}{state?.status ? ` · ${state.status}` : ""}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
