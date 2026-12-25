import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHosted, tokenOf, type Browser, type Hosted, type TenantName } from "./hosted.js";
import { repositoryFile } from "../../worker/test-postgres/harness.js";

/**
 * Two installations on one database, one for each Workflow, each with the
 * same two tenants and its own workers. An installation serves one project.
 * Identity provider, CRM, GitHub, and model are doubles.
 */
let crm: Hosted;
let github: Hosted;
type People = Record<TenantName, { requester: Browser; reviewer: Browser }>;
let crmPeople: People;
let githubPeople: People;
const TENANTS = ["acme", "globex"] as const;
const NUMBERS = [11, 12, 13];

async function people(hosted: Hosted): Promise<People> {
  const of = async (tenant: TenantName) => {
    hosted.person(`req-${tenant}`, tenant, "requester", "reviewer");
    hosted.person(`rev-${tenant}`, tenant, "reviewer");
    return { requester: await hosted.signIn(`req-${tenant}`), reviewer: await hosted.signIn(`rev-${tenant}`) };
  };
  return { acme: await of("acme"), globex: await of("globex") };
}
beforeAll(async () => {
  [crm, github] = await Promise.all([startHosted(), startHosted("issue-triage")]);
  for (const tenant of TENANTS) {
    crm.crm[tenant].state.account.name = `CRM secret of ${tenant}`;
    for (const account of Object.values(crm.crm[tenant].state.others)) account.name = `CRM secret of ${tenant}`;
    for (const number of [7, ...NUMBERS]) github.github[tenant].state.issues.set(number, { number, title: `Issue secret of ${tenant}`, body: "Checkout fails with an error.", state: "open", labels: [] });
  }
  [crmPeople, githubPeople] = await Promise.all([people(crm), people(github)]);
  await Promise.all([crm.startWorker("crm.a"), crm.startWorker("crm.b"), github.startWorker("github.a"), github.startWorker("github.b")]);
});
afterAll(() => Promise.all([crm?.stop(), github?.stop()]));

describe("both Workflows for two tenants at the same time", () => {
  it("every Run completes once, with its own tenant's data, credential, requester, and evidence", async () => {
    const approve = async (hosted: Hosted, tenant: TenantName, who: People[TenantName], runId: string, changes?: object[]) => {
      const { approvalId, expectedFingerprint } = await hosted.waiting(tenant, runId);
      const { text } = await who.reviewer.studio(`/runs/${runId}/workspace`);
      expect(text).toContain(`secret of ${tenant}`);
      expect(text).not.toContain(`secret of ${tenant === "acme" ? "globex" : "acme"}`);
      const decided = changes
        ? await who.reviewer.act(`/approvals/${approvalId}/edit-and-approve`, { expectedFingerprint, reason: "Better.", changes })
        : await who.reviewer.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint });
      expect(decided.status, decided.text).toBe(200);
      await hosted.reaches(tenant, runId, "COMPLETED");
      return runId;
    };
    const crmRuns = (tenant: TenantName) => Promise.all(["acc002", "acc003", "acc004"].map(async (account) => approve(crm, tenant, crmPeople[tenant], await crm.start(crmPeople[tenant].requester, account))));
    const githubRuns = (tenant: TenantName) => Promise.all(NUMBERS.map(async (number) => approve(github, tenant, githubPeople[tenant], await github.startIssue(githubPeople[tenant].requester, tenant, number),
      [{ path: "arguments.priority", value: "p0" }, { path: "arguments.labels", value: ["bug", "security"] }, { path: "arguments.commentBody", value: `Edited by ${tenant} for ${number}.` }])));
    const [crmAcme, crmGlobex, githubAcme, githubGlobex] = await Promise.all([crmRuns("acme"), crmRuns("globex"), githubRuns("acme"), githubRuns("globex")]);

    const all = [[crm, crmPeople, { acme: crmAcme, globex: crmGlobex }], [github, githubPeople, { acme: githubAcme, globex: githubGlobex }]] as const;
    const everyRun = [...crmAcme, ...crmGlobex, ...githubAcme, ...githubGlobex];
    for (const [hosted, who, runs] of all) for (const tenant of TENANTS) {
      const { store, readAudit } = hosted.backend(tenant);
      expect([...await store.listRunIds()].sort()).toEqual([...runs[tenant]].sort());
      for (const runId of everyRun.filter((item) => !runs[tenant].includes(item))) expect(await store.getRun(runId)).toBeUndefined();
      for (const runId of runs[tenant]) {
        expect((await store.getRun(runId))?.requester?.id).toBe(who[tenant].requester.id);
        const { events, valid } = await readAudit([runId]);
        expect(valid).toBe(true);
        expect(events.find((event) => event.type === "approval.resolved")?.actor?.id).toBe(who[tenant].reviewer.id);
      }
    }
    for (const tenant of TENANTS) {
      expect(crm.crm[tenant].state).toMatchObject({ applied: 3, puts: 3, refused: 0 });
      expect(github.github[tenant].state.refused).toBe(0);
      expect(github.github[tenant].state.comments.map((item) => item.body.split("\n")[0]).sort()).toEqual(NUMBERS.map((number) => `Edited by ${tenant} for ${number}.`));
      for (const number of NUMBERS) expect(github.github[tenant].state.issues.get(number)!.labels).toEqual(["priority:p0", "bug", "security"]);
    }
    // Neither installation called the other's target system.
    expect(crm.github.acme.state.requests).toEqual([]);
    expect(github.crm.acme.state.puts).toBe(0);
  });
});

describe("issue triage under the hosted rules", () => {
  it("the requester cannot approve, another tenant finds nothing, and a locked field changes nothing", async () => {
    const { requester, reviewer } = githubPeople.acme;
    const other = githubPeople.globex.reviewer;
    const runId = await github.startIssue(requester, "acme");
    const { approvalId, expectedFingerprint } = await github.waiting("acme", runId);
    const edit = (path: string, value: unknown) => ({ expectedFingerprint, reason: "x", changes: [{ path, value }] });

    // The requester has the reviewer role too. It does not help for their own Run.
    expect((await requester.act(`/approvals/${approvalId}/resolve`, { decision: "approved", expectedFingerprint })).status).toBe(403);
    expect((await requester.act(`/approvals/${approvalId}/edit-and-approve`, edit("arguments.priority", "p0"))).status).toBe(403);
    for (const reply of [await other.studio(`/runs/${runId}`), await other.studio(`/approvals/${approvalId}`), await other.act(`/approvals/${approvalId}/edit-and-approve`, edit("arguments.priority", "p0")), await crmPeople.acme.reviewer.studio(`/runs/${runId}`)]) {
      expect(reply.status).toBe(404);
      expect(reply.text).not.toContain("secret");
    }
    for (const [path, value] of [["arguments.repo", "gears"], ["arguments.issueNumber", 12], ["arguments.labels", ["wontfix"]]] as const) expect([400, 422]).toContain((await reviewer.act(`/approvals/${approvalId}/edit-and-approve`, edit(path, value))).status);
    expect((await github.approval("acme", approvalId)).status).toBe("pending");
    expect(github.github.acme.state.issues.get(7)!.labels).toEqual([]);

    // The signed link shows the typed fields, and approves for its own reviewer.
    const { links } = await github.link("acme", runId, reviewer.id);
    const preview = await reviewer.send("POST", "/api/v1/remote/preview", { token: tokenOf(links.approve) });
    expect(preview.body.change.fields.map((field: { type: string }) => field.type)).toEqual(["choice", "string_list", "text"]);
    expect((await reviewer.send("POST", "/api/v1/remote/decision", { token: tokenOf(links.approve) })).body.status).toBe("approved");
    await github.reaches("acme", runId, "COMPLETED");
    expect(github.github.acme.state.issues.get(7)!.labels).toEqual(["priority:p1", "bug"]);
  });
});

describe("the export of corrections (ADR-053)", () => {
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [repositoryFile("apps/control-plane/dist/corrections/main.js"), "export", "--project", github.root, "--workflow", "issue-triage-auto-resume", ...args], { env: github.env, encoding: "utf8", timeout: 30_000 });
    return { status, output: `${stdout}${stderr}` };
  };

  it("takes one tenant that agreed, and nothing of another", () => {
    const { status, output } = run("--tenant", "acme");
    expect(status, output).toBe(0);
    const folder = join(github.root, ".aao/corrections");
    const cases = readdirSync(folder).filter((file) => file.endsWith(".json")).map((file) => readFileSync(join(folder, file), "utf8"));
    expect(cases).toHaveLength(NUMBERS.length);
    const text = cases.join("\n") + output;
    expect(text).toContain("Edited by acme for 11.");
    expect(text).toContain("Issue secret of acme");
    expect(text).not.toMatch(/globex|token-of-|hook-secret/i);
    for (const { requester, reviewer } of Object.values(githubPeople)) for (const { id } of [requester, reviewer]) expect(text).not.toContain(id);
  });

  it("refuses a tenant that did not agree, an unknown one, and a call without one", () => {
    expect(run("--tenant", "globex")).toMatchObject({ status: 2, output: expect.stringContaining("has not agreed") });
    for (const args of [[], ["--tenant", "default"], ["--tenant", "other"]]) expect(run(...args)).toMatchObject({ status: 2, output: expect.stringContaining("--tenant must name one tenant") });
  });
});
