import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CorrectionCaseSchema, correctionEvaluation, createEvaluatorRegistry, deterministicGraders, evaluate, proposalEvidence, type CorrectionCase } from "@aao/evaluation";
import { GOOD_ASSESSMENT, chat, startEspoDouble, startModelDouble } from "../../../examples/account-qualification/test/doubles.js";
import { TOKEN, startGitHubDouble } from "../../../packages/integration-github-issues/test/double.js";
import { runEvalCi } from "../../../packages/framework/src/cli/eval/ci.js";
// @ts-expect-error a plain script without types
import { addCorrections } from "../../../scripts/corrections-add.mjs";
import { runCorrections } from "../src/corrections/cli.js";
import { createRedactor } from "../src/corrections/redact.js";
import { createStudioOperationRuntime } from "../src/studio/operations.js";

/**
 * From a reviewer's correction to a regression gate, for both Workflows
 * (ADR-053): real projects, real Studio operations, real export. The CRM,
 * GitHub, and the model are HTTP doubles.
 */
const savedEnv = { ...process.env };
const DRAFT = { priority: "p1", labels: ["bug"], rationale: "Checkout is broken.", commentBody: "Thanks for the report. It works on my machine." };
const answer = (draft: unknown) => ({ status: 200, body: chat(JSON.stringify(draft)) });
const PROJECTS = {
  "account-qualification": {
    requester: "demo.analyst", reviewer: "demo.manager", input: { accountId: "acc001" },
    draft: GOOD_ASSESSMENT as object, better: { ...GOOD_ASSESSMENT as object, qualificationType: "Reseller" } as object,
    changes: [{ path: "arguments.newType", value: "Reseller" }], codes: ["CORRECTION_NOT_FOLLOWED"],
  },
  "issue-triage": {
    requester: "demo.triager", reviewer: "demo.maintainer", input: { owner: "acme", repo: "widgets", issueNumber: 7 },
    // The better answer is in other words than the reviewer's, and its labels come in another order.
    draft: DRAFT as object, better: { ...DRAFT, priority: "p0", labels: ["security", "bug"], commentBody: "Sorry for the trouble. A fix is on its way today." } as object,
    changes: [{ path: "arguments.priority", value: "p0" }, { path: "arguments.labels", value: ["bug", "security"] }, { path: "arguments.commentBody", value: "We can repeat this and a fix is on its way." }],
    codes: ["CORRECTION_NOT_FOLLOWED", "CORRECTION_REFUSED_TEXT_REPEATED"],
  },
};
type ProjectName = keyof typeof PROJECTS;

let folder: string;
let doubles: { espo: Awaited<ReturnType<typeof startEspoDouble>>; github: Awaited<ReturnType<typeof startGitHubDouble>>; model: Awaited<ReturnType<typeof startModelDouble>> };
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "aao-corrections-"));
  const [espo, github, model] = await Promise.all([startEspoDouble(), startGitHubDouble(), startModelDouble()]);
  doubles = { espo, github, model };
  Object.assign(process.env, {
    AAO_EXECUTION_MODE: "live", AAO_ESPOCRM_BASE_URL: espo.url, AAO_ESPOCRM_API_KEY: "test-key", AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: "acc001",
    AAO_GITHUB_API_URL: github.url, AAO_GITHUB_TOKEN: TOKEN, AAO_GITHUB_ALLOWED_REPOSITORIES: "acme/widgets", AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: model.url, AAO_OLLAMA_MODEL: "double",
  });
});
afterEach(async () => {
  await Promise.all([doubles.espo.close(), doubles.github.stop(), doubles.model.close()]);
  rmSync(folder, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

async function open(name: ProjectName) {
  const source = join(process.cwd(), "examples", name);
  if (!existsSync(join(source, "dist/requester-host.js"))) throw new Error(`Build examples/${name} before this proof.`);
  const root = join(folder, name);
  for (const item of ["aao.project.json", "workflows", "dist", "package.json"]) cpSync(join(source, item), join(root, item), { recursive: true });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir");
  const project = PROJECTS[name];
  const operations = await createStudioOperationRuntime(root);
  const requester = { principal: { id: project.requester, type: "user" }, authority: "execute", hostEntry: "dist/requester-host.js" } as never;
  const reviewer = { principal: { id: project.reviewer, type: "user" }, authority: "review", hostEntry: "dist/reviewer-host.js" } as never;
  return {
    root, project,
    /** A Run up to its Approval, with this answer from the model. */
    async start(runId: string, draft: object = project.draft, values: unknown = project.input) {
      doubles.model.state.next = answer(draft);
      expect(await operations.startRun(requester, { workflowId: name, runId, values } as never)).toMatchObject({ status: "WAITING_FOR_APPROVAL", failureCode: null });
      const { createProjectStudioAggregation } = await import("../src/studio/project-source.js");
      const wait = (await createProjectStudioAggregation(root).run(runId))!.durable!.wait!;
      const decide = (input: object) => operations.resolveApproval(reviewer, { approvalId: wait.approvalId!, expectedFingerprint: wait.requestFingerprint!, reason: "Better.", ...input } as never);
      return { decide };
    },
    cli: async (command: string, ...args: string[]) => runCorrections([command, "--project", root, ...args], process.env, folder),
  };
}
const casesIn = (root: string) => readdirSync(join(root, ".aao/corrections")).filter((file) => file.endsWith(".json")).map((file) => ({ file: join(root, ".aao/corrections", file), value: JSON.parse(readFileSync(join(root, ".aao/corrections", file), "utf8")) as CorrectionCase }));
const gate = async (root: string) => runEvalCi({ root, suite: "corrections" });

describe.each(["account-qualification", "issue-triage"] as const)("the correction of a %s Run", (name) => {
  it("becomes a case, and the gate fails for the old output and passes for the corrected one", async () => {
    const { root, project, start, cli } = await open(name);
    await (await start("run.edited")).decide({ decision: "approved", reason: "Better evidence.", changes: project.changes });
    const exported = await cli("export", "--workflow", name);
    expect(exported.exitCode, exported.output).toBe(0);
    const [entry] = casesIn(root);
    const correction = CorrectionCaseSchema.parse(entry!.value);
    expect(correction).toMatchObject({ workflowId: name, decision: "edited", input: project.input, reason: "Better evidence.", audit: { streamId: "run:run.edited" }, changes: project.changes.map(({ path, value }) => ({ path, approved: value })) });
    expect(correction.artifacts.map((item) => item.name)).toContain("brief.md");
    expect(readFileSync(join(root, ".aao/corrections/.gitignore"), "utf8")).toBe("*\n");
    // The same decision always gives the same case.
    await cli("export", "--workflow", name);
    expect(casesIn(root)).toEqual([entry]);

    // Into the suite, in the canonical formats, through the same gate that `pnpm check` runs.
    expect(await addCorrections(folder, [correction])).toEqual({ version: "1.0.0", added: [correction.caseId], cases: 2 });
    const passed = await gate(folder);
    expect(passed.output).toMatch(/Cases: 2\/2 matched/);
    expect(passed.exitCode).toBe(0);
    await expect(addCorrections(folder, [correction])).rejects.toThrow(/already in the suite/);
    // The verdicts come from the grader. If the old output were accepted, the gate would fail.
    const { definition, cases, fixtures } = correctionEvaluation(correction);
    expect(cases.map((item) => item.expected)).toEqual([{ status: "failed", reasonCodes: project.codes }, { status: "passed" }]);
    const judge = (evidence: object) => evaluate({ definition, mode: "OFFLINE", registry: createEvaluatorRegistry(deterministicGraders()), evidence: evidence as never });
    expect((await judge(fixtures[`${correction.caseId}.draft`]!)).status).toBe("failed");
    expect((await judge(fixtures[`${correction.caseId}.corrected`]!)).status).toBe("passed");
    const dataset = join(folder, "evals/datasets/corrections.v1.json");
    const text = readFileSync(dataset, "utf8");
    writeFileSync(dataset, JSON.stringify({ ...JSON.parse(text), cases: JSON.parse(text).cases.slice(1) }));
    expect((await gate(folder)).exitCode).toBe(1);

    // The Workflow itself, run again: the old model answer still fails, and a better one passes.
    await start("run.old");
    const old = await cli("check", "--case", entry!.file, "--run", "run.old");
    expect([old.exitCode, JSON.parse(old.output).status]).toEqual([1, "failed"]);
    await start("run.better", project.better);
    const better = await cli("check", "--case", entry!.file, "--run", "run.better");
    expect([better.exitCode, JSON.parse(better.output).status], better.output).toEqual([0, "passed"]);
  });

  it("a refusal becomes a case that only the same proposal fails", async () => {
    const { root, project, start, cli } = await open(name);
    await (await start("run.refused")).decide({ decision: "rejected", reason: "Not enough evidence." });
    await cli("export", "--workflow", name);
    const [entry] = casesIn(root);
    expect(entry!.value).toMatchObject({ decision: "rejected", approvedPayload: null, reason: "Not enough evidence." });
    await addCorrections(folder, [entry!.value]);
    expect((await gate(folder)).exitCode).toBe(0);
    await start("run.same");
    expect((await cli("check", "--case", entry!.file, "--run", "run.same")).output).toContain("CORRECTION_REFUSED_PROPOSAL_REPEATED");
    await start("run.other", project.better);
    expect((await cli("check", "--case", entry!.file, "--run", "run.other")).exitCode).toBe(0);
  });
});

/** Built at run time, so that no scanner mistakes this file for a leak. */
const fake = (prefix: string, length = 36) => prefix + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb3dEf6hIj9k".slice(0, length);
const SECRETS: [kind: string, text: string, secret: string][] = [
  ["GitHub token", `use ${fake("ghp_")} here`, fake("ghp_")],
  ["GitHub fine-grained token", fake("github_pat_"), fake("github_pat_")],
  ["bearer token", `curl -H "Authorization: Bearer ${fake("", 30)}"`, fake("", 30)],
  ["bearer token alone", `the bearer ${fake("", 30)} failed`, fake("", 30)],
  ["basic credentials", `Basic ${Buffer.from("user:hunter2-hunter2").toString("base64")}`, Buffer.from("user:hunter2-hunter2").toString("base64")],
  ["cookie", "Cookie: sid=abc123; theme=dark\nnext line", "sid=abc123"],
  ["set-cookie", "set-cookie: aao_session=zzz999; HttpOnly", "zzz999"],
  ["API key header", "X-Api-Key: 9f8e7d6c", "9f8e7d6c"],
  ["API key assignment", "ESPO_API_KEY=9f8e7d6c5b4a", "9f8e7d6c5b4a"],
  ["password in JSON", '{"dbPassword": "correct-horse"}', "correct-horse"],
  ["JWT", `eyJhbGciOiJIUzI1NiJ9.${fake("", 20)}.${fake("", 24)}`, fake("", 20)],
  ["AAO key", `aaok.acme.k1.${fake("", 24)}`, fake("", 24)],
  ["AWS key", "AKIA" + "IOSFODNN7EXAMPLE", "AKIA" + "IOSFODNN7EXAMPLE"],
  ["model provider key", fake("sk-proj-"), fake("sk-proj-")],
  ["private key", `-----BEGIN ${"RSA"} PRIVATE KEY-----\n${fake("")}\n-----END RSA PRIVATE KEY-----`, fake("")],
  ["URL credentials", "postgres://aao:s3cr3t-pw@db.internal/aao", "s3cr3t-pw"],
  ["URL token", "https://x.test/cb?access_token=abcd1234&x=1", "abcd1234"],
  ["Slack webhook", "https://hooks.slack.com/services/T0/B0/abcdef", "abcdef"],
  ["email address", "Ask jane.doe@example.com about it", "jane.doe@example.com"],
];

describe("redaction", () => {
  it.each(SECRETS)("removes a %s, and changes nothing the second time", (_kind, text, secret) => {
    const once = createRedactor().text(text);
    expect(once).not.toContain(secret);
    expect(once).toContain("[redacted:");
    expect(createRedactor().text(once)).toBe(once);
  });

  it("keeps ordinary text, and removes values by their key and by their exact value", () => {
    const ordinary = "The basic plan fails. Bearer of bad news: token refresh loops after 3 tries, see https://example.com/a?b=1 and @maintainer.";
    expect(createRedactor().text(ordinary)).toBe(ordinary);
    const redactor = createRedactor([["person", "demo.manager"], ["credential", "plain words secret"]]);
    expect(redactor.json({ session_id: 42, nested: [{ apiKey: "x" }], note: "demo.manager wrote plain words secret", ok: true })).toEqual({ session_id: "[redacted:field]", nested: [{ apiKey: "[redacted:field]" }], note: "[redacted:person] wrote [redacted:credential]", ok: true });
    expect(redactor.counts).toEqual({ field: 2, person: 1, credential: 1 });
  });

  it("finishes at once on hostile text", () => {
    const started = Date.now();
    for (const part of ["a", "-", "eyJ", "token", "a@", "a.", "bearer ", "x://a:"]) createRedactor().text(part.repeat(60_000 / part.length));
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("what leaves", () => {
  it("holds no credential and no person, wherever they stood in the Run", async () => {
    const { root, start, cli } = await open("issue-triage");
    const issue = doubles.github.state.issues.get(7)!;
    issue.title = `Login fails for jane.doe@example.com ${fake("ghp_")}`;
    issue.body = `${SECRETS.map(([, text]) => text).join("\n")}\n<script>alert(1)</script>`;
    await (await start("run.secrets", { ...DRAFT, rationale: `Seen with ${fake("sk-proj-")}` })).decide({ decision: "approved", reason: `demo.maintainer: rotate ${TOKEN} and Bearer ${fake("", 30)}`, changes: [{ path: "arguments.priority", value: "p0" }] });
    const { output } = await cli("export", "--workflow", "issue-triage");
    const [entry] = casesIn(root);
    const written = readFileSync(entry!.file, "utf8") + output;
    for (const [kind, , secret] of SECRETS) expect(written.includes(secret), kind).toBe(false);
    expect(written).not.toContain(TOKEN);
    expect(written).not.toMatch(/demo\.(maintainer|triager)/);
    expect(entry!.value.redactions).toMatchObject({ person: 1, credential: 1 });
    // The rest of the context is still there.
    expect(entry!.value.artifacts.find((item) => item.name === "brief.md")!.content).toContain("Login fails for");
  });

  it("refuses a case whose compared value is private, or that the Audit chain does not prove", async () => {
    const { root, start, cli } = await open("issue-triage");
    await (await start("run.private", { ...DRAFT, commentBody: "Write to jane.doe@example.com." })).decide({ decision: "approved", changes: [{ path: "arguments.commentBody", value: "Thanks. We will look at it." }] });
    await (await start("run.spacing")).decide({ decision: "approved", changes: [{ path: "arguments.commentBody", value: `${DRAFT.commentBody.toUpperCase()} ` }] });
    await (await start("run.plain")).decide({ decision: "approved" });
    await (await start("run.changed")).decide({ decision: "rejected", reason: "No." });
    // The recorder writes shortly after the decision.
    const event = await vi.waitFor(() => {
      const files = (readdirSync(join(root, ".aao"), { recursive: true }) as string[]).filter((file) => /[/\\]audit[/\\].*\.json$/.test(file)).map((file) => join(root, ".aao", file));
      const found = files.find((file) => /"approval\.resolved"/.test(readFileSync(file, "utf8")) && /"run\.changed"/.test(readFileSync(file, "utf8")));
      if (!found) throw new Error("The decision is not in the Audit yet.");
      return found;
    });
    writeFileSync(event, readFileSync(event, "utf8").replaceAll('"rejected"', '"approved"'));

    const result = await cli("export", "--workflow", "issue-triage");
    expect(result.exitCode).toBe(1);
    const { exported, refused } = JSON.parse(result.output) as { exported: unknown[]; refused: { runId: string; code: string }[] };
    expect(exported).toEqual([]);
    expect(Object.fromEntries(refused.map((item) => [item.runId, item.code]))).toEqual({ "run.private": "CORRECTION_PRIVATE_VALUE", "run.spacing": "CORRECTION_NOTHING_TO_COMPARE", "run.changed": "CORRECTION_EVIDENCE_MISMATCH" });
    expect(existsSync(join(root, ".aao/corrections"))).toBe(false);
  });

  it("needs a Workflow, exports only that one, and never writes into a folder in use", async () => {
    const { root, project, start, cli } = await open("account-qualification");
    await (await start("run.edited")).decide({ decision: "approved", changes: project.changes });
    expect(await cli("export")).toMatchObject({ exitCode: 2, output: expect.stringContaining("--workflow") });
    expect(JSON.parse((await cli("export", "--workflow", "account-qualification-auto-resume")).output).exported).toEqual([]);
    expect(await cli("export", "--workflow", "account-qualification", "--out", join(root, "workflows"))).toMatchObject({ exitCode: 2, output: expect.stringContaining("--out") });
    expect(await cli("export", "--workflow", "account-qualification", "--tenant", "acme")).toMatchObject({ exitCode: 2, output: expect.stringContaining("no tenants") });
  });

  it("a required phrase must stand in the approved text, and is then required", async () => {
    const { root, project, start, cli } = await open("issue-triage");
    await (await start("run.edited")).decide({ decision: "approved", changes: project.changes });
    await cli("export", "--workflow", "issue-triage");
    const [entry] = casesIn(root);
    await expect(addCorrections(folder, [entry!.value], ["not in it"])).rejects.toMatchObject({ code: "CORRECTION_PHRASE_NOT_APPROVED" });
    expect(existsSync(join(folder, "evals"))).toBe(false);
    await addCorrections(folder, [entry!.value], ["A fix is on its way"]);
    expect((await gate(folder)).exitCode).toBe(0);
    const { definition } = correctionEvaluation(entry!.value, { requiredPhrases: ["A fix is on its way"] });
    const proposal = { ...entry!.value.approvedPayload, arguments: { ...(entry!.value.approvedPayload as { arguments: object }).arguments, commentBody: "We look at it." } };
    const result = await evaluate({ definition, mode: "OFFLINE", registry: createEvaluatorRegistry(deterministicGraders()), evidence: proposalEvidence({ runId: "run.x", workflowId: "issue-triage", workflowVersion: "1.0.0", status: "WAITING_FOR_APPROVAL" }, proposal) });
    expect(result.assertions.filter((item) => item.status === "failed").map((item) => item.reasonCode)).toEqual(["CORRECTION_PHRASE_MISSING"]);
  });
});

describe("the committed cases", () => {
  const folderOf = join(process.cwd(), "evals/corrections");
  const committed = readdirSync(folderOf).filter((file) => file.endsWith(".json")).map((file) => ({ file: join(folderOf, file), value: CorrectionCaseSchema.parse(JSON.parse(readFileSync(join(folderOf, file), "utf8"))) }));

  it("cover an edit and a refusal of both Workflows, and hold nothing that redaction would remove", () => {
    expect(committed.map(({ value }) => `${value.workflowId} ${value.decision}`).sort()).toEqual(["account-qualification edited", "account-qualification rejected", "issue-triage edited", "issue-triage rejected"]);
    for (const { value } of committed) expect(createRedactor().json(value)).toEqual(value);
  });

  it("are the cases that the gate runs", () => {
    const read = (file: string) => JSON.parse(readFileSync(join(process.cwd(), "evals", file), "utf8")) as Record<string, unknown[]>;
    const derived = committed.map(({ value }) => correctionEvaluation(value));
    const byId = (items: readonly unknown[]) => [...items as { id: string }[]].sort((left, right) => left.id.localeCompare(right.id));
    expect(byId(read("definitions/corrections.v1.json").definitions!)).toEqual(byId(derived.map((item) => item.definition)));
    expect(byId(read("datasets/corrections.v1.json").cases!)).toEqual(byId(derived.flatMap((item) => item.cases)));
    for (const item of derived) for (const [name, bundle] of Object.entries(item.fixtures)) expect(read(`fixtures/corrections/${name}.json`)).toEqual(bundle);
  });

  it("still catch the scripted models of the examples, which give the refused answers", async () => {
    Object.assign(process.env, { AAO_EXECUTION_MODE: "fixture", AAO_FIXTURE_CRM_STATE: join(folder, "crm.json"), AAO_FIXTURE_GITHUB_STATE: join(folder, "github.json") });
    for (const name of ["account-qualification", "issue-triage"] as const) {
      const { start, cli } = await open(name);
      for (const [index, { file, value }] of committed.filter((item) => item.value.workflowId === name).entries()) {
        await start(`run.again.${index}`, undefined, value.input);
        const { exitCode, output } = await cli("check", "--case", file, "--run", `run.again.${index}`);
        expect([exitCode, (JSON.parse(output) as { status: string }).status], output).toEqual([1, "failed"]);
      }
    }
  });
});
