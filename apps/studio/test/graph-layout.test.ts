import { describe, expect, it } from "vitest";
import type { StudioWorkflow } from "../src/api";
import { layoutGraph } from "../src/graph-layout";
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

describe("layoutGraph", () => {
  it("assigns increasing x ranks instead of wrapping every four columns", () => {
    const layout = layoutGraph(linear);
    const xs = layout.nodes.map((node) => node.x);
    expect(layout.nodes.map((node) => node.id)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
    expect(layout.edges).toHaveLength(6);
    expect(layout.nodes).toHaveLength(7);
  });

  it("is deterministic for equivalent input", () => {
    const first = layoutGraph(linear);
    const second = layoutGraph({ ...linear, nodes: [...linear.nodes].reverse() });
    expect(second.nodes.map((node) => `${node.id}:${node.x}:${node.y}`)).toEqual(first.nodes.map((node) => `${node.id}:${node.x}:${node.y}`));
    expect(second.edges.map((edge) => edge.points)).toEqual(first.edges.map((edge) => edge.points));
  });

  it("places branch and join nodes without overlap", () => {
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
    const layout = layoutGraph(diamond);
    const boxes = layout.nodes.map((node) => ({ id: node.id, x1: node.x, y1: node.y, x2: node.x + node.width, y2: node.y + node.height }));
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
    expect(layout.nodes.find((node) => node.id === "left")?.rank).toBe(layout.nodes.find((node) => node.id === "right")?.rank);
    expect(layout.edges).toHaveLength(4);
  });

  it("does not draw a semantic group box over nodes of another group", () => {
    const layout = layoutGraph(linear);
    for (const group of layout.groups) {
      const outsiders = layout.nodes.filter((node) => node.group !== group.label
        && node.x < group.x + group.width && node.x + node.width > group.x
        && node.y < group.y + group.height && node.y + node.height > group.y);
      expect(outsiders.map((node) => node.id), group.label).toEqual([]);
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
