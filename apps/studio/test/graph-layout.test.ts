import { describe, expect, it } from "vitest";
import type { StudioWorkflow } from "../src/api";
import {
  channelOccupiesNode,
  chooseComposition,
  fitViewTransform,
  humanNodeLabel,
  layoutGraph,
  polylineHitsNodes,
} from "../src/graph-layout";
import { edgeKey, executionDisplay, isObservedTransition, responsibilityGroup } from "../src/graph-semantics";

function workflow(partial: Partial<StudioWorkflow> & Pick<StudioWorkflow, "nodes" | "edges" | "entryNodeId">): StudioWorkflow {
  return {
    workflowId: "demo",
    version: "1.0.0",
    name: "Demo",
    planFingerprint: "abc",
    nodeCount: partial.nodes.length,
    terminalNodeIds: [],
    toolRefs: [],
    modelPolicyRefs: [],
    requiredApproverRoleIds: [],
    ...partial,
  };
}

const linear = workflow({
  entryNodeId: "a",
  nodes: [
    { id: "a", kind: "deterministic", name: "Intake" },
    { id: "b", kind: "tool", name: "Lookup", permissionClasses: ["read_only"] },
    { id: "c", kind: "model", name: "Assess" },
    { id: "d", kind: "deterministic", name: "Validate" },
    { id: "e", kind: "approval", name: "Approve", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"] },
    { id: "f", kind: "tool", name: "Apply", permissionClasses: ["external_side_effect"] },
    { id: "g", kind: "final_output", name: "Done" },
  ],
  edges: [
    { sourceNodeId: "a", targetNodeId: "b", conditional: false },
    { sourceNodeId: "b", targetNodeId: "c", conditional: false },
    { sourceNodeId: "c", targetNodeId: "d", conditional: false },
    { sourceNodeId: "d", targetNodeId: "e", conditional: false },
    { sourceNodeId: "e", targetNodeId: "f", conditional: false },
    { sourceNodeId: "f", targetNodeId: "g", conditional: false },
  ],
});

const diamond = workflow({
  entryNodeId: "start",
  nodes: [
    { id: "start", kind: "deterministic" },
    { id: "left", kind: "tool" },
    { id: "right", kind: "tool" },
    { id: "join", kind: "deterministic" },
  ],
  edges: [
    { sourceNodeId: "start", targetNodeId: "left", conditional: true },
    { sourceNodeId: "start", targetNodeId: "right", conditional: true },
    { sourceNodeId: "left", targetNodeId: "join", conditional: false },
    { sourceNodeId: "right", targetNodeId: "join", conditional: false },
  ],
});

const converging = workflow({
  entryNodeId: "intake",
  nodes: [
    { id: "intake", kind: "deterministic" },
    { id: "read_a", kind: "tool", permissionClasses: ["read_only"] },
    { id: "read_b", kind: "tool", permissionClasses: ["read_only"] },
    { id: "merge", kind: "model" },
    { id: "approve", kind: "approval", permissionClasses: ["external_side_effect"] },
    { id: "apply", kind: "tool", permissionClasses: ["external_side_effect"] },
  ],
  edges: [
    { sourceNodeId: "intake", targetNodeId: "read_a", conditional: false },
    { sourceNodeId: "intake", targetNodeId: "read_b", conditional: false },
    { sourceNodeId: "read_a", targetNodeId: "merge", conditional: false },
    { sourceNodeId: "read_b", targetNodeId: "merge", conditional: false },
    { sourceNodeId: "merge", targetNodeId: "approve", conditional: false },
    { sourceNodeId: "approve", targetNodeId: "apply", conditional: false },
  ],
});

function assertNoOverlaps(layout: ReturnType<typeof layoutGraph>) {
  const boxes = layout.nodes.map((node) => ({ id: node.id, x1: node.x, y1: node.y, x2: node.x + node.width, y2: node.y + node.height }));
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlap = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
      expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
    }
  }
}

describe("layoutGraph", () => {
  it("keeps a wide linear graph as increasing x ranks", () => {
    const layout = layoutGraph(linear, { viewport: { width: 2400, height: 400 }, orientation: "horizontal" });
    expect(layout.composition).toBe("ranked");
    expect(layout.orientation).toBe("horizontal");
    const xs = layout.nodes.map((node) => node.x);
    expect(layout.nodes.map((node) => node.id)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
    expect(layout.edges).toHaveLength(6);
  });

  it("wraps a long linear graph to fill a typical canvas instead of a single clipped row", () => {
    const layout = layoutGraph(linear, { viewport: { width: 960, height: 400 } });
    expect(layout.composition).toBe("wrapped");
    const ys = new Set(layout.nodes.map((node) => Math.round(node.y)));
    expect(ys.size).toBeGreaterThan(1);
    const fit = fitViewTransform(layout, { width: 960, height: 400 });
    expect(fit.scale).toBeGreaterThan(0.72);
    expect(layout.width * fit.scale).toBeLessThanOrEqual(960);
    expect(layout.height * fit.scale).toBeLessThanOrEqual(400);
    assertNoOverlaps(layout);
  });

  it("uses vertical ranks when the viewport is tall and narrow", () => {
    const layout = layoutGraph(linear, { viewport: { width: 360, height: 900 }, orientation: "vertical" });
    expect(layout.orientation).toBe("vertical");
    const ys = layout.nodes.map((node) => node.y);
    for (let i = 1; i < ys.length; i += 1) expect(ys[i]!).toBeGreaterThan(ys[i - 1]!);
  });

  it("is deterministic for equivalent input", () => {
    const first = layoutGraph(linear, { viewport: { width: 960, height: 400 } });
    const second = layoutGraph({ ...linear, nodes: [...linear.nodes].reverse() }, { viewport: { width: 960, height: 400 } });
    expect(second.nodes.map((node) => `${node.id}:${node.x}:${node.y}`)).toEqual(first.nodes.map((node) => `${node.id}:${node.x}:${node.y}`));
    expect(second.edges.map((edge) => edge.points)).toEqual(first.edges.map((edge) => edge.points));
  });

  it("places branch and join nodes without overlap", () => {
    const layout = layoutGraph(diamond, { viewport: { width: 960, height: 400 } });
    assertNoOverlaps(layout);
    expect(layout.nodes.find((node) => node.id === "left")?.rank).toBe(layout.nodes.find((node) => node.id === "right")?.rank);
    expect(layout.edges).toHaveLength(4);
  });

  it("places a converging graph without overlap or mixed groups", () => {
    const layout = layoutGraph(converging, { viewport: { width: 960, height: 400 } });
    assertNoOverlaps(layout);
    for (const group of layout.groups) {
      const outsiders = layout.nodes.filter((node) => node.group !== group.label
        && node.x < group.x + group.width && node.x + node.width > group.x
        && node.y < group.y + group.height && node.y + node.height > group.y);
      expect(outsiders.map((node) => node.id), group.label).toEqual([]);
    }
  });

  it("does not draw a semantic group box over nodes of another group", () => {
    const layout = layoutGraph(linear, { viewport: { width: 2400, height: 400 }, orientation: "horizontal" });
    for (const group of layout.groups) {
      const outsiders = layout.nodes.filter((node) => node.group !== group.label
        && node.x < group.x + group.width && node.x + node.width > group.x
        && node.y < group.y + group.height && node.y + node.height > group.y);
      expect(outsiders.map((node) => node.id), group.label).toEqual([]);
    }
  });

  it("routes long-span edges around intermediate node rectangles", () => {
    const skip = workflow({
      entryNodeId: "a",
      nodes: [
        { id: "a", kind: "deterministic" },
        { id: "b", kind: "tool" },
        { id: "c", kind: "model" },
        { id: "d", kind: "final_output" },
      ],
      edges: [
        { sourceNodeId: "a", targetNodeId: "b", conditional: false },
        { sourceNodeId: "b", targetNodeId: "c", conditional: false },
        { sourceNodeId: "c", targetNodeId: "d", conditional: false },
        { sourceNodeId: "a", targetNodeId: "d", conditional: true },
      ],
    });
    const layout = layoutGraph(skip, { viewport: { width: 1600, height: 400 }, orientation: "horizontal" });
    const long = layout.edges.find((edge) => edge.sourceNodeId === "a" && edge.targetNodeId === "d");
    expect(long).toBeTruthy();
    expect(polylineHitsNodes(long!.points, layout.nodes, new Set(["a", "d"]))).toBe(false);
  });

  it("keeps adjacent-rank channels out of occupied node interiors", () => {
    const layout = layoutGraph(diamond, { viewport: { width: 960, height: 400 } });
    for (const edge of layout.edges) {
      const from = layout.nodes.find((node) => node.id === edge.sourceNodeId)!;
      const to = layout.nodes.find((node) => node.id === edge.targetNodeId)!;
      if (Math.abs(from.rank - to.rank) !== 1) continue;
      const vertical = edge.points.filter((point, index) => {
        const next = edge.points[index + 1];
        return next && Math.abs(point.x - next.x) < 0.5;
      });
      for (const point of vertical) {
        expect(channelOccupiesNode(point.x, layout.nodes.filter((node) => node.id !== from.id && node.id !== to.id))).toBe(false);
      }
    }
  });

  it("keeps disconnected and unknown-edge endpoints instead of dropping nodes", () => {
    const messy = workflow({
      entryNodeId: "keep",
      nodes: [
        { id: "keep", kind: "deterministic" },
        { id: "orphan", kind: "model" },
      ],
      edges: [
        { sourceNodeId: "keep", targetNodeId: "missing", conditional: false },
        { sourceNodeId: "ghost", targetNodeId: "keep", conditional: false },
      ],
    });
    const layout = layoutGraph(messy);
    expect(layout.nodes.map((node) => node.id).sort()).toEqual(["keep", "orphan"]);
    expect(layout.edges).toHaveLength(0);
  });
});

describe("viewport fit", () => {
  it("contains a graph without a 20% scale floor", () => {
    const tiny = fitViewTransform({ width: 8000, height: 4000 }, { width: 400, height: 200 });
    expect(tiny.scale).toBeLessThan(0.2);
    expect(tiny.scale).toBeGreaterThan(0);
    expect(8000 * tiny.scale).toBeLessThanOrEqual(400);
  });

  it("prefers wrapping a linear chain in a landscape canvas", () => {
    const choice = chooseComposition(9, 1, { width: 960, height: 400 });
    expect(choice.composition).toBe("wrapped");
    expect(choice.wrapColumns).toBeGreaterThan(1);
    expect(choice.wrapColumns).toBeLessThan(9);
  });
});

describe("presentation labels", () => {
  it("humanizes identifiers without using them as a business phase", () => {
    expect(humanNodeLabel({ id: "get_account" })).toBe("Get Account");
    expect(humanNodeLabel({ id: "intake", name: "Intake" })).toBe("Intake");
  });
});

describe("graph semantics", () => {
  it("groups from kind and permission class, not node names", () => {
    expect(responsibilityGroup({ id: "approve-customer", kind: "approval" }, "intake")).toBe("Governance");
    expect(responsibilityGroup({ id: "intake", kind: "deterministic" }, "intake")).toBe("Intake");
    expect(responsibilityGroup({ id: "intake", kind: "deterministic" }, "other")).toBe("Deterministic validation");
    expect(responsibilityGroup({ id: "apply", kind: "tool", permissionClasses: ["external_side_effect"] }, "intake")).toBe("External execution");
  });

  it("does not treat co-execution as an observed transition", () => {
    expect(isObservedTransition("a", "b", { observed: new Set() })).toBe(false);
    expect(isObservedTransition("a", "b", { observed: new Set([edgeKey("a", "b")]) })).toBe(true);
    expect(executionDisplay({ executed: true, status: "FAILED" }, "execution")).toBe("failed");
    expect(executionDisplay({ executed: true }, "architecture")).toBe("planned");
  });
});
