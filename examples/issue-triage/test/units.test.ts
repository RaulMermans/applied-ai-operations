import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseWorkflowSource } from "../../../packages/workflow-dsl/src/index.js";
import { LiveExecutionError, persistLiveProviderIdentity, resolveLiveProviders, resolveTriageExecutionMode } from "../src/execution-mode.js";
import { MAX_TRIAGE_LABELS, TRIAGE_LABELS } from "../src/labels.js";
import { createLiveTriageAdapter } from "../src/live-model.js";
import { buildTriageRequest } from "../src/model-request.js";

const LIVE = { AAO_EXECUTION_MODE: "live", AAO_GITHUB_TOKEN: "secret-token", AAO_GITHUB_ALLOWED_REPOSITORIES: "b/two, a/one", AAO_MODEL_PROVIDER: "ollama", AAO_OLLAMA_BASE_URL: "http://127.0.0.1:11434/", AAO_OLLAMA_MODEL: "m" };

describe("the two Workflow files", () => {
  type Parsed = { nodes: { kind: string; config: Record<string, unknown> }[]; edges: unknown };
  const load = (id: string) => {
    const parsed = parseWorkflowSource(readFileSync(join(process.cwd(), `examples/issue-triage/workflows/${id}.yaml`), "utf8"), "yaml");
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    return structuredClone(Object.values(parsed).find((value) => value !== null && typeof value === "object" && "nodes" in value)) as Parsed;
  };
  it("differ only in the automatic resume, and list the labels the code uses", () => {
    const [manual, auto] = [load("issue-triage"), load("issue-triage-auto-resume")];
    const approval = auto.nodes.find((node) => node.kind === "approval")!;
    expect(approval.config.autoResumeOnApproval).toBe(true);
    delete approval.config.autoResumeOnApproval;
    expect([auto.nodes, auto.edges]).toEqual([manual.nodes, manual.edges]);
    const { editable } = approval.config.editPolicy as { editable: Record<string, unknown>[] };
    expect(editable[1]).toMatchObject({ allowedValues: [...TRIAGE_LABELS], maxItems: MAX_TRIAGE_LABELS });
  });
});

describe("execution mode", () => {
  it("is fixture by default, and never guesses", () => {
    expect(resolveTriageExecutionMode({})).toBe("fixture");
    expect(resolveTriageExecutionMode({ AAO_MODEL_PROVIDER: "scripted" })).toBe("fixture");
    for (const env of [{ AAO_GITHUB_TOKEN: "x" }, { AAO_MODEL_PROVIDER: "ollama" }, { AAO_EXECUTION_MODE: "maybe" }]) expect(() => resolveTriageExecutionMode(env)).toThrow(LiveExecutionError);
  });

  it("needs every live setting", () => {
    for (const key of ["AAO_GITHUB_TOKEN", "AAO_GITHUB_ALLOWED_REPOSITORIES", "AAO_MODEL_PROVIDER", "AAO_OLLAMA_BASE_URL", "AAO_OLLAMA_MODEL"]) expect(() => resolveLiveProviders({ ...LIVE, [key]: "" }), key).toThrow(LiveExecutionError);
    expect(() => resolveLiveProviders({ ...LIVE, AAO_MODEL_PROVIDER: "openai-compatible" })).toThrow(/AAO_MODEL_API_BASE_URL/);
  });

  it("records the targets without a credential, and refuses to change them", () => {
    const root = mkdtempSync(join(tmpdir(), "aao-triage-id-"));
    try {
      const { identity } = resolveLiveProviders(LIVE);
      expect(identity.github.allowedRepositories).toEqual(["a/one", "b/two"]);
      persistLiveProviderIdentity(root, identity);
      persistLiveProviderIdentity(root, identity);
      expect(readFileSync(join(root, "provider-identity.json"), "utf8")).not.toContain("secret-token");
      expect(() => persistLiveProviderIdentity(root, resolveLiveProviders({ ...LIVE, AAO_GITHUB_ALLOWED_REPOSITORIES: "c/three" }).identity)).toThrow(/another target/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("live model adapter, against a local double", () => {
  const call = async (kind: "ollama" | "openai-compatible", status: number, body: unknown, apiKey?: string) => {
    const seen: { url?: string; authorization?: string; body?: Record<string, unknown> } = {};
    const server = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => { text += String(chunk); }).on("end", () => {
        Object.assign(seen, { url: request.url, authorization: request.headers.authorization, body: JSON.parse(text) });
        response.writeHead(status).end(typeof body === "string" ? body : JSON.stringify(body));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { adapter } = createLiveTriageAdapter({ kind, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: "m" }, apiKey);
      const result = await adapter.invoke(buildTriageRequest("run.x", { title: "t" }) as never, { signal: AbortSignal.timeout(5_000) } as never);
      return { result, seen };
    } finally { await new Promise((done) => server.close(done)); }
  };

  it("speaks the OpenAI chat API with a schema and a key", async () => {
    const { result, seen } = await call("openai-compatible", 200, { choices: [{ message: { content: '{"priority":"p1"}' } }] }, "key");
    expect(result).toMatchObject({ status: "succeeded", output: { priority: "p1" } });
    expect(seen).toMatchObject({ url: "/v1/chat/completions", authorization: "Bearer key", body: { model: "m", response_format: { type: "json_schema", json_schema: { strict: true } } } });
  });

  it("speaks the Ollama API", async () => {
    const { result, seen } = await call("ollama", 200, { message: { content: "{}" } });
    expect(result.status).toBe("succeeded");
    expect(seen).toMatchObject({ url: "/v1/api/chat", authorization: undefined, body: { format: { type: "object" } } });
  });

  it("reports a refusal and an answer that is no JSON", async () => {
    expect((await call("ollama", 503, {})).result).toEqual({ status: "failed", reason: "provider_error" });
    expect((await call("openai-compatible", 200, { choices: [] })).result).toEqual({ status: "failed", reason: "unparseable_output" });
    expect((await call("openai-compatible", 200, { choices: [{ message: { content: "Sure!" } }] })).result).toEqual({ status: "failed", reason: "unparseable_output" });
  });
});
