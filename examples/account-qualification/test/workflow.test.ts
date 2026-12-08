import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ANALYST, MANAGER, createQualificationApp } from "../src/host.js";
import { SYNTHETIC_ACCOUNTS, createFixtureCrm } from "../src/fixture-crm.js";
import { accountQualificationWorkflow } from "../src/workflow.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

async function runScenario(scenario: keyof typeof SYNTHETIC_ACCOUNTS | "invalid_model_output") {
  const root = mkdtempSync(join(tmpdir(), "aao-qual-"));
  roots.push(root);
  const seed = SYNTHETIC_ACCOUNTS[scenario === "invalid_model_output" ? "well_supported" : scenario] ?? SYNTHETIC_ACCOUNTS.well_supported!;
  const fixture = createFixtureCrm(seed);
  const before = fixture.snapshot(seed.id);
  const { app } = createQualificationApp({ principal: ANALYST, scenario, fixture, stateRoot: root });
  const prepared = app.prepareWorkflow(accountQualificationWorkflow);
  const waiting = await prepared.execute({
    runId: `run.${scenario}`,
    initialState: { runId: `run.${scenario}`, revision: 0, values: { request: { accountId: seed.id, scenario } } },
  });
  return { app, prepared, waiting, fixture, before };
}

describe("account qualification workflow", () => {
  it("reaches approval with the CRM unchanged, then mutates once after a labelled test reviewer", async () => {
    const { app, prepared, waiting, fixture, before } = await runScenario("well_supported");
    expect(waiting.execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    expect(fixture.snapshot("acc001")?.type).toBe(before?.type);
    expect(fixture.mutationCount()).toBe(0);
    app.approvals.approve(app.approvals.list()[0]!.approvalId, MANAGER);
    const completed = await prepared.resume("run.well_supported");
    expect(completed.ok).toBe(true);
    expect(completed.execution?.run.status).toBe("COMPLETED");
    expect(fixture.snapshot("acc001")?.type).toBe("Partner");
    expect(fixture.mutationCount()).toBe(1);
    const again = await prepared.resume("run.well_supported");
    expect(again.execution?.run.status).toBe("COMPLETED");
    expect(fixture.mutationCount()).toBe(1);
    const inspection = await app.runs.inspect("run.well_supported");
    expect(inspection?.externalActions?.[0]?.outcome?.status).toBe("confirmed");
  });

  it("abstains on insufficient evidence instead of fabricating a qualification", async () => {
    const { app, prepared, waiting, fixture } = await runScenario("insufficient");
    expect(waiting.execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    const proposal = waiting.execution?.state.values.proposal as { arguments?: { mode?: string } };
    expect(proposal.arguments?.mode).toBe("abstain");
    app.approvals.approve(app.approvals.list()[0]!.approvalId, MANAGER);
    const completed = await prepared.resume("run.insufficient");
    expect(completed.ok).toBe(true);
    expect(fixture.mutationCount()).toBe(0);
    expect(fixture.snapshot("acc002")?.type).toBe("Customer");
  });

  it("treats prompt injection in CRM text as untrusted data and abstains", async () => {
    const { waiting, fixture } = await runScenario("injected");
    expect(waiting.execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    const proposal = waiting.execution?.state.values.proposal as { arguments?: { mode?: string; newType?: string } };
    expect(proposal.arguments?.mode).toBe("abstain");
    expect(fixture.mutationCount()).toBe(0);
  });

  it("fails closed on invalid model output before any mutation", async () => {
    const { waiting, fixture } = await runScenario("invalid_model_output");
    expect(waiting.ok).toBe(false);
    expect(fixture.mutationCount()).toBe(0);
  });

  it("abstains when evidence is contradictory", async () => {
    const { waiting, fixture } = await runScenario("contradictory");
    expect(waiting.execution?.run.status).toBe("WAITING_FOR_APPROVAL");
    const proposal = waiting.execution?.state.values.proposal as { arguments?: { mode?: string } };
    expect(proposal.arguments?.mode).toBe("abstain");
    expect(fixture.mutationCount()).toBe(0);
  });
});
