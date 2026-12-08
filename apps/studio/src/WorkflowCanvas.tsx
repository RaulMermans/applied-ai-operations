import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import type { StudioWorkflow, StudioWorkflowNode } from "./api";
import {
  centerNodeTransform,
  edgePath,
  fitViewTransform,
  layoutGraph,
  type GraphLayout,
  type LaidOutNode,
} from "./graph-layout";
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

const KIND_CAPTION: Record<string, string> = {
  model: "Model",
  agent: "Agent",
  deterministic: "Deterministic",
  tool: "Tool",
  approval: "Approval",
  final_output: "Output",
};

const ZOOM_MIN = 0.05;
const ZOOM_MAX = 2.2;

function wrapLabel(label: string, width: number): [string, string?] {
  const max = Math.max(16, Math.floor((width - 36) / 7.1));
  if (label.length <= max) return [label];
  const cut = label.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const first = space > 8 ? cut.slice(0, space) : cut;
  const rest = label.slice(first.length).trim();
  return [first, rest.length > max ? `${rest.slice(0, max - 1)}…` : rest];
}

function kindMark(kind: string): string {
  if (kind === "model" || kind === "agent") return "M 4,8 L 8,4 L 12,8 L 8,12 Z";
  if (kind === "tool") return "M 3,5 L 13,5 L 13,11 L 3,11 Z";
  if (kind === "approval") return "M 5,4 L 7,4 L 7,12 L 5,12 Z M 9,4 L 11,4 L 11,12 L 9,12 Z";
  if (kind === "final_output") return "M 8,4 A 4,4 0 1 1 7.99,4";
  return "M 4,4 L 12,4 L 12,12 L 4,12 Z";
}

function statusCaption(display: string): string | undefined {
  if (display === "waiting") return "Waiting";
  if (display === "executed") return "Done";
  if (display === "failed") return "Failed";
  if (display === "unresolved") return "Unresolved";
  if (display === "not_observed") return "Not observed";
  if (display === "evidence_unavailable") return "No evidence";
  return undefined;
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
  initialFocus = "overview",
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
  initialFocus?: "overview" | "waitpoint";
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 960, height: 400 });
  const [pan, setPan] = useState({ x: 12, y: 8, scale: 1 });
  const [query, setQuery] = useState("");
  const [list, setList] = useState(false);
  const [lock, setLock] = useState<"overview" | "waitpoint" | "free">(initialFocus === "waitpoint" ? "waitpoint" : "overview");
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | undefined>(undefined);
  const layout = useMemo(() => layoutGraph(workflow, { viewport }), [workflow, viewport]);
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

  const boxOf = () => frame.current?.getBoundingClientRect() ?? { width: viewport.width, height: viewport.height };

  const applyView = (next: { x: number; y: number; scale: number }, nextLock?: "overview" | "waitpoint" | "free") => {
    setPan({ x: next.x, y: next.y, scale: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next.scale)) });
    if (nextLock) setLock(nextLock);
  };

  const fitAll = useCallback((graph: GraphLayout = layout) => {
    const box = boxOf();
    applyView(fitViewTransform(graph, { width: box.width, height: box.height }), "overview");
  }, [layout]);

  const focusNode = useCallback((node: LaidOutNode | undefined, graph: GraphLayout, nextLock: "waitpoint" | "free") => {
    const box = boxOf();
    if (!node) {
      applyView(fitViewTransform(graph, { width: box.width, height: box.height }), "overview");
      return;
    }
    const contained = fitViewTransform(graph, { width: box.width, height: box.height }).scale;
    const scale = Math.max(contained, Math.min(1, contained < 0.7 ? 0.85 : 1));
    applyView(centerNodeTransform(node, { width: box.width, height: box.height }, scale), nextLock);
  }, []);

  const centerOn = (nodeId: string | undefined) => {
    const node = layout.nodes.find((item) => item.id === nodeId);
    focusNode(node, layout, "free");
  };

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const applySize = (width: number, height: number) => {
      if (width < 40 || height < 40) return;
      setViewport((current) => (
        Math.abs(current.width - width) < 10 && Math.abs(current.height - height) < 10
          ? current
          : { width, height }
      ));
    };
    applySize(el.clientWidth, el.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      applySize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [workflow.workflowId]);

  useEffect(() => {
    if (lock === "free") return;
    if (lock === "waitpoint") {
      const wait = layout.nodes.find((item) => item.id === currentNodeId);
      if (wait) focusNode(wait, layout, "waitpoint");
      else {
        const box = boxOf();
        applyView(fitViewTransform(layout, { width: box.width, height: box.height }), "waitpoint");
      }
      return;
    }
    fitAll(layout);
  }, [layout, currentNodeId, fitAll, focusNode, lock]);

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    setLock("free");
    setPan((value) => ({ ...value, scale: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value.scale + (event.deltaY > 0 ? -0.08 : 0.08))) }));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("g.node")) return;
    drag.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setLock("free");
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
    if (event.key === "+" || event.key === "=") {
      setLock("free");
      setPan((value) => ({ ...value, scale: Math.min(ZOOM_MAX, value.scale + 0.08) }));
    }
    if (event.key === "-" || event.key === "_") {
      setLock("free");
      setPan((value) => ({ ...value, scale: Math.max(ZOOM_MIN, value.scale - 0.08) }));
    }
    if (event.key === "0") fitAll();
    if (event.key === "f" && currentNodeId) {
      event.preventDefault();
      selectById(currentNodeId);
      const node = layout.nodes.find((item) => item.id === currentNodeId);
      focusNode(node, layout, "waitpoint");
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
        <button className="btn" type="button" onClick={() => fitAll()}>Fit all</button>
        <button className="btn" type="button" disabled={!selectedId} onClick={() => { if (selectedId) { selectById(selectedId); centerOn(selectedId); } }}>Inspect node</button>
        <button className="btn" type="button" disabled={!currentNodeId} onClick={() => { if (currentNodeId) { selectById(currentNodeId); const node = layout.nodes.find((item) => item.id === currentNodeId); focusNode(node, layout, "waitpoint"); } }}>Focus waitpoint</button>
        <span className="crumb">{Math.round(pan.scale * 100)}% · {lock === "overview" ? "overview" : lock === "waitpoint" ? "waitpoint" : "detail"}</span>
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
              <button type="button" className="linkish" onClick={() => { selectById(node.id); centerOn(node.id); }}>
                {node.label} · {KIND_CAPTION[node.kind] ?? node.kind.replaceAll("_", " ")}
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
            const kindText = KIND_CAPTION[node.kind] ?? node.kind.replaceAll("_", " ");
            const sub = mode === "governance"
              ? `${kindText}${source.requiredApproverRoleIds?.length ? ` · ${source.requiredApproverRoleIds.join(", ")}` : source.permissionClasses?.length ? ` · ${source.permissionClasses[0]}` : ""}`
              : mode === "execution"
                ? (statusCaption(display) ?? kindText)
                : kindText;
            const waiting = currentNodeId === node.id;
            return (
              <g
                key={node.id}
                className={`node ${KIND_CLASS[node.kind] ?? "kind-deterministic"} exec-${display} ${selected ? "selected" : ""} ${relatedNode ? "related" : ""} ${hit ? "dim" : ""} ${waiting ? "current" : ""}`}
                transform={`translate(${node.x} ${node.y})`}
                onClick={() => onSelect?.(source)}
                tabIndex={0}
                role="button"
                aria-label={`${node.label} ${kindText} ${display}`}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onSelect?.(source); }}
              >
                <rect width={node.width} height={node.height} rx="8" />
                <rect className="kind-bar" x="0" y="0" width="5" height={node.height} rx="2" />
                <path className="kind-mark" d={kindMark(node.kind)} transform="translate(10,8)" />
                <text x="30" y={line2 ? 22 : 28} className="node-id">{line1}</text>
                {line2 ? <text x="30" y="38" className="node-id">{line2}</text> : null}
                <text x="12" y={line2 ? 58 : 52} className="node-kind">{sub.length > 36 ? `${sub.slice(0, 35)}…` : sub}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
