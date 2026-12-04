import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import type { StudioWorkflow, StudioWorkflowNode } from "./api";
import { edgePath, layoutGraph } from "./graph-layout";
import {
  executionDisplay,
  isObservedTransition,
  MODE_LABEL,
  neighbors,
  type GraphMode,
  type NodeOverlay,
  type TraversalEvidence,
} from "./graph-semantics";

export type { NodeOverlay, GraphMode, TraversalEvidence };

const KIND_CLASS: Record<string, string> = {
  model: "kind-model",
  deterministic: "kind-deterministic",
  tool: "kind-tool",
  approval: "kind-approval",
  final_output: "kind-final",
  agent: "kind-model",
};

function containScale(width: number, height: number, box: { width: number; height: number }): number {
  if (box.width <= 0 || box.height <= 0) return 1;
  return Math.min(1, (box.width - 20) / width, (box.height - 20) / height);
}

function wrapLabel(label: string, width: number): [string, string?] {
  const max = Math.max(18, Math.floor((width - 24) / 7.2));
  if (label.length <= max) return [label];
  const cut = label.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const first = space > 8 ? cut.slice(0, space) : cut;
  const rest = label.slice(first.length).trim();
  return [first, rest.length > max ? `${rest.slice(0, max - 1)}…` : rest];
}

export function WorkflowCanvas({
  workflow,
  overlay,
  selectedId,
  onSelect,
  mode,
  onModeChange,
  currentNodeId,
  traversal,
  listFallback = true,
}: {
  workflow: StudioWorkflow;
  overlay?: Record<string, NodeOverlay>;
  selectedId?: string;
  onSelect?: (node: StudioWorkflowNode) => void;
  mode: GraphMode;
  onModeChange: (mode: GraphMode) => void;
  currentNodeId?: string;
  traversal?: TraversalEvidence;
  listFallback?: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 12, y: 8, scale: 1 });
  const [query, setQuery] = useState("");
  const [list, setList] = useState(false);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | undefined>(undefined);
  const layout = useMemo(() => layoutGraph(workflow), [workflow]);
  const related = useMemo(() => {
    if (!selectedId) return { upstream: new Set<string>(), downstream: new Set<string>() };
    const hop = neighbors(workflow, selectedId);
    return { upstream: new Set(hop.upstream), downstream: new Set(hop.downstream) };
  }, [workflow, selectedId]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return new Set<string>();
    return new Set(workflow.nodes.filter((node) => `${node.id} ${node.name ?? ""}`.toLowerCase().includes(q)).map((node) => node.id));
  }, [query, workflow.nodes]);

  const applyPan = (x: number, y: number, scale: number) => {
    setPan({ x, y, scale: Math.min(2.2, Math.max(0.2, scale)) });
  };

  const fit = () => {
    const box = frame.current?.getBoundingClientRect();
    const scale = containScale(layout.width, layout.height, { width: box?.width ?? 720, height: box?.height ?? 360 });
    applyPan(10, 10, scale);
  };

  const centerOn = (nodeId: string | undefined) => {
    const node = layout.nodes.find((item) => item.id === nodeId);
    const box = frame.current?.getBoundingClientRect();
    if (!node || !box) return;
    const scale = pan.scale;
    applyPan(box.width / 2 - (node.x + node.width / 2) * scale, box.height / 2 - (node.y + node.height / 2) * scale, scale);
  };

  useEffect(() => {
    const box = frame.current?.getBoundingClientRect();
    const contained = containScale(layout.width, layout.height, { width: box?.width ?? 720, height: box?.height ?? 360 });
    applyPan(16, 16, contained >= 0.92 ? contained : 1);
  }, [layout.width, layout.height, workflow.workflowId]);

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    setPan((value) => ({ ...value, scale: Math.min(2.2, Math.max(0.2, value.scale + (event.deltaY > 0 ? -0.08 : 0.08))) }));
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
  const selectById = (id: string) => {
    const node = workflow.nodes.find((item) => item.id === id);
    if (node) onSelect?.(node);
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "+" || event.key === "=") setPan((value) => ({ ...value, scale: Math.min(2.2, value.scale + 0.08) }));
    if (event.key === "-" || event.key === "_") setPan((value) => ({ ...value, scale: Math.max(0.2, value.scale - 0.08) }));
    if (event.key === "0") fit();
    if (event.key === "f" && currentNodeId) {
      event.preventDefault();
      selectById(currentNodeId);
      centerOn(currentNodeId);
    }
    if (event.key === "c" && selectedId) {
      event.preventDefault();
      centerOn(selectedId);
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const ordered = layout.nodes;
      const index = Math.max(0, ordered.findIndex((item) => item.id === selectedId));
      const next = event.key === "ArrowRight" || event.key === "ArrowDown"
        ? ordered[(index + 1) % ordered.length]
        : ordered[(index - 1 + ordered.length) % ordered.length];
      if (next) selectById(next.id);
    }
  };

  return (
    <div className="canvas-shell">
      <div className="canvas-toolbar">
        <div className="mode-switch" role="tablist" aria-label="Graph information mode">
          {(["architecture", "execution", "governance"] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={mode === item}
              className={mode === item ? "btn btn-primary" : "btn"}
              onClick={() => onModeChange(item)}
            >
              {MODE_LABEL[item]}
            </button>
          ))}
        </div>
        <button className="btn" type="button" onClick={fit}>Fit</button>
        <button className="btn" type="button" disabled={!selectedId} onClick={() => centerOn(selectedId)}>Center</button>
        <button className="btn" type="button" disabled={!currentNodeId} onClick={() => { if (currentNodeId) { selectById(currentNodeId); centerOn(currentNodeId); } }}>Focus waitpoint</button>
        <span className="crumb">{Math.round(pan.scale * 100)}%</span>
        <input
          className="input canvas-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search node name or id"
          aria-label="Search nodes"
        />
        {listFallback ? (
          <button className="btn" type="button" aria-pressed={list} onClick={() => setList((value) => !value)}>
            {list ? "Hide list" : "List"}
          </button>
        ) : null}
      </div>
      {list ? (
        <ol className="graph-list">
          {layout.nodes.map((node) => (
            <li key={node.id}>
              <button type="button" className="linkish" onClick={() => selectById(node.id)}>
                {node.label} · {node.kind.replaceAll("_", " ")}
                {node.group ? ` · ${node.group}` : ""}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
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
          width={layout.width}
          height={layout.height}
          role="img"
          aria-label={`${MODE_LABEL[mode]} graph for ${workflow.name}`}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${pan.scale})`, transformOrigin: "0 0" }}
        >
          <defs>
            <marker id="aao-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0.6 L7,4 L0,7.4" fill="none" stroke="#6a7380" strokeWidth="1.2" />
            </marker>
            <marker id="aao-arrow-on" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0.6 L7,4 L0,7.4" fill="none" stroke="#8fba98" strokeWidth="1.2" />
            </marker>
          </defs>
          {mode === "architecture" ? layout.groups.map((group) => (
            <g key={group.id} className="graph-group">
              <rect x={group.x} y={group.y} width={group.width} height={group.height} rx="10" />
              <text x={group.x + 10} y={group.y + 14}>{group.label}</text>
            </g>
          )) : null}
          {layout.edges.map((edge) => {
            const observed = mode === "execution" && isObservedTransition(edge.sourceNodeId, edge.targetNodeId, traversal);
            const relatedEdge = selectedId === edge.sourceNodeId || selectedId === edge.targetNodeId;
            return (
              <path
                key={`${edge.sourceNodeId}-${edge.targetNodeId}`}
                className={`edge${edge.conditional ? " conditional" : ""}${observed ? " observed" : ""}${relatedEdge ? " related" : ""}`}
                d={edgePath(edge.points)}
                markerEnd={observed ? "url(#aao-arrow-on)" : "url(#aao-arrow)"}
              />
            );
          })}
          {layout.nodes.map((node) => {
            const source = workflow.nodes.find((item) => item.id === node.id);
            if (!source) return null;
            const state = overlay?.[node.id];
            const display = executionDisplay(state, mode);
            const selected = selectedId === node.id;
            const [line1, line2] = wrapLabel(node.label, node.width);
            const hit = query && matches.size > 0 && !matches.has(node.id);
            const relatedNode = related.upstream.has(node.id) || related.downstream.has(node.id);
            const sub = mode === "governance"
              ? `${node.kind.replaceAll("_", " ")}${source.permissionClasses?.length ? ` · ${source.permissionClasses.join(", ")}` : ""}${source.requiredApproverRoleIds?.length ? ` · review ${source.requiredApproverRoleIds.join(", ")}` : ""}`
              : mode === "execution"
                ? `${display.replaceAll("_", " ")}${state?.status ? ` · ${state.status}` : ""}`
                : `${node.kind.replaceAll("_", " ")}${source.toolRef ? ` · ${source.toolRef}` : ""}${source.modelPolicyId ? ` · ${source.modelPolicyId}` : ""}`;
            return (
              <g
                key={node.id}
                className={`node ${KIND_CLASS[node.kind] ?? "kind-deterministic"} exec-${display} ${selected ? "selected" : ""} ${relatedNode ? "related" : ""} ${hit ? "dim" : ""} ${currentNodeId === node.id ? "current" : ""}`}
                transform={`translate(${node.x} ${node.y})`}
                onClick={() => onSelect?.(source)}
                tabIndex={0}
                role="button"
                aria-label={`${node.label} ${node.kind} ${display}`}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect?.(source); }}
              >
                <rect width={node.width} height={node.height} rx="8" />
                <text x="12" y={line2 ? 22 : 28} className="node-id">{line1}</text>
                {line2 ? <text x="12" y="38" className="node-id">{line2}</text> : null}
                <text x="12" y={line2 ? 56 : 50} className="node-kind">{sub.length > 42 ? `${sub.slice(0, 41)}…` : sub}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
