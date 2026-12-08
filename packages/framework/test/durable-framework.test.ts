import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileDurabilityStore } from "@aao/durability";
import { createAAO, defineGovernance, defineTool, defineWorkflow, type WorkflowExecutionResult } from "../src/index.js";
import { alice, bob, countingTool, governanceInput, initialState, mallory, sessions } from "./support.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });
const tempRoot = () => { const root = mkdtempSync(join(tmpdir(), "aao-fw-durable-")); roots.push(root); return root; };

const workflow = defineWorkflow({
  schemaVersion: 1,
  id: "account.update",
  version: "1.0.0",
  name: "Account update",
  entryNodeId: "approve",
  nodes: [
    { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["write_draft"], requiredApproverRoleIds: ["manager"] } },
    { id: "draft", kind: "tool", config: { toolRef: { id: "crm.draft", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "draft" } },
    { id: "final", kind: "final_output", config: {} },
  ],
  edges: [
    { sourceNodeId: "approve", targetNodeId: "draft" },
    { sourceNodeId: "draft", targetNodeId: "final" },
  ],
});

function durableApp(root: string, principals: Record<string, typeof alice>, extra?: { governance?: ReturnType<typeof governanceInput>; tools?: ReturnType<typeof countingTool>[] }) {
  const host = sessions(principals);
  const draft = extra?.tools?.[0] ?? countingTool("crm.draft");
  const store = createFileDurabilityStore({ root });
  const app = createAAO({
    governance: defineGovernance(extra?.governance ?? governanceInput()),
    principalForRun: host.principalForRun,
    tools: [defineTool(draft)],
    durability: { store },
  });
  return { app, host, draft, store };
}

const failureOf = (result: WorkflowExecutionResult) => {
  if (result.ok) return undefined;
  const durability = result.failure.details?.durabilityCode;
  return typeof durability === "string" ? durability : result.failure.code;
};

describe("durable Framework façade", () => {
  it("in-memory createAAO still works without a store", async () => {
    const host = sessions({ "run-mem": alice });
    const app = createAAO({ governance: defineGovernance(governanceInput()), principalForRun: host.principalForRun, tools: [defineTool(countingTool("crm.draft"))] });
    expect(app.durable).toBe(false);
    const prepared = app.prepareWorkflow(workflow);
    const first = await prepared.execute({ runId: "run-mem", initialState: initialState("run-mem") });
    expect(first.ok && first.execution.run.status).toBe("WAITING_FOR_APPROVAL");
    await expect(prepared.resume("run-mem")).rejects.toMatchObject({ code: "FRAMEWORK_FEATURE_NOT_AVAILABLE" });
  });

  it("survives process restart at an approval wait, then an eligible reviewer completes the draft once", async () => {
    const root = tempRoot();
    const firstProcess = durableApp(root, { "run-001": alice });
    const waiting = await firstProcess.app.prepareWorkflow(workflow).execute({ runId: "run-001", initialState: initialState("run-001") });
    expect(waiting.ok && waiting.execution.run.status).toBe("WAITING_FOR_APPROVAL");
    expect(firstProcess.draft.calls()).toBe(0);
    const approvalId = waiting.execution?.wait?.referenceId;
    expect(approvalId).toBeTruthy();

    const reviewer = durableApp(root, { "run-001": bob });
    expect(reviewer.app.approvals.get(approvalId!)?.requestFingerprint).toMatch(/^[a-f0-9]{64}$/);
    reviewer.app.approvals.approve(approvalId!, bob);

    const resumed = await durableApp(root, { "run-001": alice }).app.prepareWorkflow(workflow).resume("run-001");
    expect(resumed.ok && resumed.execution.run.status).toBe("COMPLETED");
    expect(resumed.ok && resumed.execution.state.values.draft).toMatchObject({ output: { id: "crm.draft:acme" } });

    const again = await durableApp(root, { "run-001": alice }).app.prepareWorkflow(workflow).resume("run-001");
    expect(again.ok && again.execution.run.status).toBe("COMPLETED");
    const inspect = await durableApp(root, { "run-001": alice }).app.runs.inspect("run-001");
    expect(inspect?.status).toBe("COMPLETED");
    expect(inspect?.requester).toEqual(alice);
    const listed = await durableApp(root, { "run-001": alice }).app.runs.list();
    expect(listed.map((run) => run.runId)).toEqual(["run-001"]);
  });

  it("refuses a live concurrent writer instead of mutating the store", async () => {
    const { spawn } = await import("node:child_process");
    const { writeFileSync: write } = await import("node:fs");
    const root = tempRoot();
    await durableApp(root, { "run-lock": alice }).app.prepareWorkflow(workflow).execute({ runId: "run-lock", initialState: initialState("run-lock") });
    const sleeper = spawn("sleep", ["30"]);
    write(join(root, ".writer.lock", "owner.json"), `${JSON.stringify({ schemaVersion: 1, pid: sleeper.pid, token: "00000000-0000-4000-8000-000000000001" }, null, 2)}\n`);
    const blocked = await durableApp(root, { "run-lock-2": alice }).app.prepareWorkflow(workflow).execute({ runId: "run-lock-2", initialState: initialState("run-lock-2") });
    sleeper.kill();
    expect(failureOf(blocked)).toBe("DURABILITY_CONCURRENT_WRITER");
  });

  it("denies unauthorized, self, and duplicate run identity; rejected proposals never call the handler", async () => {
    const root = tempRoot();
    const { app, draft } = durableApp(root, { "run-a": alice });
    const prepared = app.prepareWorkflow(workflow);
    const waiting = await prepared.execute({ runId: "run-a", initialState: initialState("run-a") });
    const approvalId = waiting.execution?.wait?.referenceId ?? "";
    expect(() => app.approvals.approve(approvalId, mallory)).toThrow(/APPROVAL_RESOLVER_NOT_ELIGIBLE/);
    expect(() => app.approvals.approve(approvalId, alice)).toThrow(/APPROVAL_RESOLVER_NOT_ELIGIBLE/);
    app.approvals.reject(approvalId, bob);
    const rejected = await prepared.resume("run-a");
    expect(failureOf(rejected)).toBe("APPROVAL_REJECTED");
    expect(draft.calls()).toBe(0);
    const duplicate = await prepared.execute({ runId: "run-a", initialState: initialState("run-a") });
    expect(failureOf(duplicate)).toBe("DURABLE_RUN_ALREADY_EXISTS");
  });

  it("refuses a different Run owner, a changed plan, and a revoked requester on resume", async () => {
    const root = tempRoot();
    const waiting = await durableApp(root, { "run-own": alice }).app.prepareWorkflow(workflow).execute({ runId: "run-own", initialState: initialState("run-own") });
    const approvalId = waiting.execution?.wait?.referenceId ?? "";
    durableApp(root, { "run-own": bob }).app.approvals.approve(approvalId, bob);

    const otherOwner = await durableApp(root, { "run-own": bob }).app.prepareWorkflow(workflow).resume("run-own");
    expect(failureOf(otherOwner)).toBe("DURABLE_RUN_OWNER_MISMATCH");

    const changed = defineWorkflow({ ...workflow, version: "1.0.1" });
    const plan = await durableApp(root, { "run-own": alice }).app.prepareWorkflow(changed).resume("run-own");
    expect(failureOf(plan)).toBe("DURABILITY_PLAN_MISMATCH");

    const revoked = governanceInput();
    revoked.bindings = revoked.bindings.map((binding) => binding.actorId === alice.id ? { ...binding, status: "inactive" as const } : binding);
    const denied = await durableApp(root, { "run-own": alice }, { governance: revoked }).app.prepareWorkflow(workflow).resume("run-own");
    expect(failureOf(denied)).toBe("APPROVAL_REQUESTER_NOT_AUTHORIZED");
  });

  it("a modified proposal cannot reuse a previous Approval", async () => {
    const root = tempRoot();
    const first = durableApp(root, { "run-mod": alice });
    const waiting = await first.app.prepareWorkflow(workflow).execute({ runId: "run-mod", initialState: initialState("run-mod") });
    const approvalId = waiting.execution?.wait?.referenceId ?? "";
    first.app.approvals.approve(approvalId, bob);
    const fs = await import("node:fs");
    const runDir = fs.readdirSync(join(root, "runs")).find((name) => !name.startsWith("."))!;
    const checkpointDir = join(root, "runs", runDir, "checkpoints");
    const latestName = fs.readdirSync(checkpointDir).filter((name) => name.endsWith(".json")).sort().at(-1)!;
    const latest = join(checkpointDir, latestName);
    const checkpoint = JSON.parse(fs.readFileSync(latest, "utf8")) as { executionSnapshot: { stateSnapshot: { values: { proposal: { account: string } } } } };
    checkpoint.executionSnapshot.stateSnapshot.values.proposal = { account: "other" };
    (await import("node:fs")).writeFileSync(latest, `${JSON.stringify(checkpoint, null, 2)}\n`);
    const resumed = await durableApp(root, { "run-mod": alice }).app.prepareWorkflow(workflow).resume("run-mod");
    expect(["APPROVAL_REQUEST_MISMATCH", "DURABILITY_CORRUPT_STATE"]).toContain(failureOf(resumed));
  });

  it("corrupt persistence and unsupported external effects fail closed", async () => {
    const root = tempRoot();
    await durableApp(root, { "run-ok": alice }).app.prepareWorkflow(workflow).execute({ runId: "run-ok", initialState: initialState("run-ok") });
    const storeRoot = root;
    const runDir = (await import("node:fs")).readdirSync(join(storeRoot, "runs")).find((name) => !name.startsWith("."))!;
    writeFileSync(join(storeRoot, "runs", runDir, "manifest.json"), "{");
    await expect(durableApp(root, { "run-ok": alice }).app.runs.inspect("run-ok")).rejects.toMatchObject({ code: "DURABILITY_CORRUPT_STATE" });

    const risky = countingTool("risky.tool", ["external_side_effect"]);
    const blocked = await durableApp(tempRoot(), { "run-x": alice }, { tools: [risky] }).app.prepareWorkflow(defineWorkflow({
      ...workflow,
      id: "risky",
      nodes: [
        { id: "draft", kind: "tool", config: { toolRef: { id: "risky.tool", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "draft" } },
        { id: "final", kind: "final_output", config: {} },
      ],
      edges: [{ sourceNodeId: "draft", targetNodeId: "final" }],
      entryNodeId: "draft",
    })).execute({ runId: "run-x", initialState: initialState("run-x") });
    expect(failureOf(blocked)).toBe("RUNTIME_PREFLIGHT_FAILED");
    expect(risky.calls()).toBe(0);
  });
});
