import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LiveExecutionError,
  persistLiveProviderIdentity,
  resolveLiveProviders,
  resolveQualificationExecutionMode,
  type LiveProviderIdentity,
} from "../src/execution-mode.js";
import { ANALYST, createQualificationApp } from "../src/host.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

const liveEnv = {
  AAO_EXECUTION_MODE: "live",
  AAO_ESPOCRM_BASE_URL: "http://127.0.0.1:18080",
  AAO_ESPOCRM_API_KEY: "test-key-not-for-commit",
  AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: "68abcRealId",
  AAO_MODEL_PROVIDER: "ollama",
  AAO_OLLAMA_BASE_URL: "http://127.0.0.1:11434",
  AAO_OLLAMA_MODEL: "llama3.2",
} satisfies NodeJS.ProcessEnv;

describe("qualification execution mode", () => {
  it("defaults to fixture when no live provider variables are set", () => {
    expect(resolveQualificationExecutionMode({})).toBe("fixture");
  });

  it("refuses silent fallback when live variables are present without an explicit mode", () => {
    expect(() => resolveQualificationExecutionMode({ AAO_ESPOCRM_BASE_URL: "http://127.0.0.1:8080" })).toThrow(LiveExecutionError);
    expect(() => resolveQualificationExecutionMode({ AAO_MODEL_PROVIDER: "ollama" })).toThrow(/AAO_EXECUTION_MODE/);
  });

  it("fail-closes incomplete live configuration instead of using the fixture CRM or scripted model", () => {
    expect(() => resolveLiveProviders({ AAO_EXECUTION_MODE: "live", AAO_MODEL_PROVIDER: "ollama" })).toThrow(/AAO_ESPOCRM_BASE_URL/);
    expect(() =>
      createQualificationApp({
        principal: ANALYST,
        env: { AAO_EXECUTION_MODE: "live", AAO_ESPOCRM_BASE_URL: "http://127.0.0.1:8080", AAO_MODEL_PROVIDER: "scripted" },
      }),
    ).toThrow(/scripted model is not a live fallback/);
  });

  it("requires an explicit CRM allowlist and never assumes acc001", () => {
    expect(() =>
      resolveLiveProviders({
        ...liveEnv,
        AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS: "  ,  ",
      }),
    ).toThrow(/actual CRM record identifiers/);
  });

  it("records provider identity without the API key and refuses a target change on restart", () => {
    const root = mkdtempSync(join(tmpdir(), "aao-live-id-"));
    roots.push(root);
    const first = resolveLiveProviders(liveEnv);
    persistLiveProviderIdentity(root, first.identity);
    const stored = JSON.parse(readFileSync(join(root, "provider-identity.json"), "utf8")) as LiveProviderIdentity;
    expect(JSON.stringify(stored)).not.toMatch(/test-key-not-for-commit/);
    const redirected = resolveLiveProviders({ ...liveEnv, AAO_ESPOCRM_BASE_URL: "http://127.0.0.1:19999" });
    expect(() => persistLiveProviderIdentity(root, redirected.identity)).toThrow(/cannot retarget/);
    persistLiveProviderIdentity(root, first.identity);
    const { executionMode, providerIdentity } = createQualificationApp({ principal: ANALYST, stateRoot: root, env: liveEnv });
    expect(executionMode).toBe("live");
    expect(providerIdentity?.crm.baseUrl).toBe("http://127.0.0.1:18080");
    expect(providerIdentity?.allowedAccountIds).toEqual(["68abcRealId"]);
  });

  it("keeps fixture execution even when unused live names exist if the operator selected fixture", () => {
    const root = mkdtempSync(join(tmpdir(), "aao-fix-"));
    roots.push(root);
    const { executionMode } = createQualificationApp({
      principal: ANALYST,
      stateRoot: root,
      env: { AAO_EXECUTION_MODE: "fixture", AAO_ESPOCRM_BASE_URL: "http://127.0.0.1:8080" },
    });
    expect(executionMode).toBe("fixture");
  });
});
