import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class LiveExecutionError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "LiveExecutionError"; }
}

export interface LiveModelTarget { readonly kind: "ollama" | "openai-compatible"; readonly baseUrl: string; readonly model: string }
export interface LiveProviderIdentity {
  readonly schemaVersion: 1;
  readonly executionMode: "live";
  readonly github: { readonly apiUrl: string; readonly allowedRepositories: readonly string[] };
  readonly model: LiveModelTarget;
  readonly fingerprint: string;
}

const LIVE_KEYS = ["AAO_GITHUB_TOKEN", "AAO_GITHUB_ALLOWED_REPOSITORIES", "AAO_GITHUB_API_URL", "AAO_OLLAMA_MODEL", "AAO_MODEL_API_KEY", "AAO_MODEL_NAME"] as const;

/** Live is always a clear choice, and never falls back to fixtures. */
export function resolveTriageExecutionMode(env: NodeJS.ProcessEnv = process.env): "fixture" | "live" {
  const declared = env.AAO_EXECUTION_MODE?.trim();
  if (declared === "live" || declared === "fixture") return declared;
  if (declared) throw new LiveExecutionError("LIVE_EXECUTION_MODE_INVALID", "AAO_EXECUTION_MODE must be live or fixture.");
  const provider = env.AAO_MODEL_PROVIDER?.trim();
  if (LIVE_KEYS.some((key) => env[key]?.trim()) || (provider && provider !== "scripted")) {
    throw new LiveExecutionError("LIVE_EXECUTION_MODE_REQUIRED", "Live provider variables are set. Set AAO_EXECUTION_MODE=live with a complete configuration, or AAO_EXECUTION_MODE=fixture for the synthetic issues and the scripted model.");
  }
  return "fixture";
}

export function resolveLiveProviders(env: NodeJS.ProcessEnv = process.env): { identity: LiveProviderIdentity; token: string; modelApiKey?: string } {
  const required = (key: string) => {
    const value = env[key]?.trim();
    if (!value) throw new LiveExecutionError("LIVE_EXECUTION_INCOMPLETE", `Live execution requires ${key}. Fixture issues and the scripted model are not used instead.`);
    return value;
  };
  const url = (key: string) => required(key).replace(/\/+$/, "");
  const token = required("AAO_GITHUB_TOKEN");
  const allowedRepositories = required("AAO_GITHUB_ALLOWED_REPOSITORIES").split(",").map((item) => item.trim()).filter(Boolean).sort();
  const provider = env.AAO_MODEL_PROVIDER?.trim();
  if (provider !== "ollama" && provider !== "openai-compatible") throw new LiveExecutionError("LIVE_EXECUTION_INCOMPLETE", "Live execution requires AAO_MODEL_PROVIDER=ollama or openai-compatible. The scripted model is not used instead.");
  const model: LiveModelTarget = provider === "ollama"
    ? { kind: provider, baseUrl: url("AAO_OLLAMA_BASE_URL"), model: required("AAO_OLLAMA_MODEL") }
    : { kind: provider, baseUrl: url("AAO_MODEL_API_BASE_URL"), model: required("AAO_MODEL_NAME") };
  const body = {
    schemaVersion: 1 as const, executionMode: "live" as const,
    github: { apiUrl: (env.AAO_GITHUB_API_URL?.trim() || "https://api.github.com").replace(/\/+$/, ""), allowedRepositories }, model,
  };
  const modelApiKey = provider === "openai-compatible" ? env.AAO_MODEL_API_KEY?.trim() : undefined;
  return { token, identity: { ...body, fingerprint: createHash("sha256").update(JSON.stringify(body)).digest("hex") }, ...(modelApiKey ? { modelApiKey } : {}) };
}

/** Names the targets, never a credential. A store that began with one target refuses another. */
export function persistLiveProviderIdentity(stateRoot: string, identity: LiveProviderIdentity): void {
  const file = join(stateRoot, "provider-identity.json");
  if (existsSync(file)) {
    if ((JSON.parse(readFileSync(file, "utf8")) as LiveProviderIdentity).fingerprint === identity.fingerprint) return;
    throw new LiveExecutionError("PROVIDER_IDENTITY_MISMATCH", "The live providers differ from the ones this store began with. An approved change cannot move to another target. Use a new project folder.");
  }
  mkdirSync(stateRoot, { recursive: true });
  // Several processes may start at once. A rename never shows another one a half-written file.
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, `${JSON.stringify(identity, null, 2)}\n`);
  renameSync(next, file);
}
