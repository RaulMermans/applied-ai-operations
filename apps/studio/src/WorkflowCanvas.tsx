import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import type { StudioWorkflow, StudioWorkflowNode } from "./api";
import { GRAPH_NODE, layoutGraph, type NodeOverlay } from "./graph-layout";

export type { NodeOverlay };

const KIND_CLASS: Record<string, string> = {
  model: "kind-model",
  deterministic: "kind-deterministic",
  tool: "kind-tool",
  approval: "kind-approval",
  final_output: "kind-final",
  agent: "kind-model",
};

function fitScale(width: number, height: number, box: { width: number; height: number }): number {
  if (box.width <= 0 || box.height <= 0) return 1;
  return Math.min(1.15, Math.max(0.82, Math.min((box.width - 24) / width, (box.height - 24) / height)));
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
  const positions = useMemo(() => layoutGraph(workflow), [workflow]);
  const width = Math.max(640, ...[...positions.values()].map((item) => item.x + GRAPH_NODE.width + 40));
  const height = Math.max(280, ...[...positions.values()].map((item) => item.y + GRAPH_NODE.height + 40));

  const fit = () => {
    const box = frame.current?.getBoundingClientRect();
    const scale = fitScale(width, height, { width: box?.width ?? 720, height: box?.height ?? 360 });
    setPan({ x: 16, y: 12, scale });
  };

  useEffect(() => {
    fit();
    const node = frame.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fit());
    observer.observe(node);
    return () => observer.disconnect();
  }, [width, height, workflow.workflowId]);

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    setPan((value) => ({ ...value, scale: Math.min(1.8, Math.max(0.72, value.scale + (event.deltaY > 0 ? -0.08 : 0.08))) }));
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
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "+" || event.key === "=") setPan((value) => ({ ...value, scale: Math.min(1.8, value.scale + 0.08) }));
    if (event.key === "-" || event.key === "_") setPan((value) => ({ ...value, scale: Math.max(0.72, value.scale - 0.08) }));
    if (event.key === "0") fit();
    if (event.key === "ArrowRight" || event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      const nodes = workflow.nodes;
      const index = Math.max(0, nodes.findIndex((item) => item.id === selectedId));
      const next = event.key === "ArrowRight" || event.key === "ArrowDown"
        ? nodes[(index + 1) % nodes.length]
        : nodes[(index - 1 + nodes.length) % nodes.length];
      if (next) onSelect?.(next);
    }
  };

  return (
    <div className="canvas-shell">
      <div className="canvas-toolbar">
        <button className="btn" type="button" onClick={fit}>Fit</button>
        <span className="crumb">{Math.round(pan.scale * 100)}%</span>
        <span className="crumb">Inspection graph · arrows select · 0 fits</span>
      </div>
      <div
        ref={frame}
        className="canvas"
        tabIndex={0}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => { drag.current = undefined; }}
        onPointerLeave={() => { drag.current = undefined; }}
        onKeyDown={onKey}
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
            const x1 = from.x + GRAPH_NODE.width;
            const y1 = from.y + GRAPH_NODE.height / 2;
            const x2 = to.x;
            const y2 = to.y + GRAPH_NODE.height / 2;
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
            const executed = state?.executed === true;
            return (
              <g
                key={node.id}
                className={`node ${KIND_CLASS[node.kind] ?? "kind-deterministic"} ${selected ? "selected" : ""} ${executed ? "executed" : "planned"}`}
                transform={`translate(${position.x} ${position.y})`}
                onClick={() => onSelect?.(node)}
                tabIndex={0}
                role="button"
                aria-label={`${label} ${node.kind} ${executed ? "observed" : "planned"}`}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect?.(node); }}
              >
                <rect width={GRAPH_NODE.width} height={GRAPH_NODE.height} rx="8" />
                <text x="12" y="24" className="node-id">{label.length > 22 ? `${label.slice(0, 21)}…` : label}</text>
                <text x="12" y="44" className="node-kind">
                  {node.kind}{executed ? " · observed" : " · planned"}{state?.status ? ` · ${state.status}` : ""}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
