import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type QualificationExecutionMode = "fixture" | "live";

export class LiveExecutionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "LiveExecutionError";
    this.code = code;
  }
}

export interface LiveProviderIdentity {
  readonly schemaVersion: 1;
  readonly executionMode: "live";
  readonly crm: { readonly kind: "espocrm-http"; readonly baseUrl: string };
  readonly model: { readonly kind: "ollama"; readonly baseUrl: string; readonly model: string };
  readonly allowedAccountIds: readonly string[];
  readonly fingerprint: string;
}

const LIVE_INTENT_KEYS = [
  "AAO_EXECUTION_MODE",
  "AAO_ESPOCRM_BASE_URL",
  "AAO_ESPOCRM_API_KEY",
  "AAO_MODEL_PROVIDER",
  "AAO_OLLAMA_BASE_URL",
  "AAO_OLLAMA_MODEL",
] as const;

export function resolveQualificationExecutionMode(
  env: NodeJS.ProcessEnv = process.env,
): QualificationExecutionMode {
  const declared = env.AAO_EXECUTION_MODE?.trim();
  if (declared === "live" || declared === "fixture") return declared;
  if (declared !== undefined && declared.length > 0) {
    throw new LiveExecutionError(
      "LIVE_EXECUTION_MODE_INVALID",
      "AAO_EXECUTION_MODE must be live or fixture.",
    );
  }
  const liveIntent =
    Boolean(env.AAO_ESPOCRM_BASE_URL?.trim()) ||
    Boolean(env.AAO_ESPOCRM_API_KEY?.trim()) ||
    env.AAO_MODEL_PROVIDER?.trim() === "ollama" ||
    Boolean(env.AAO_OLLAMA_BASE_URL?.trim()) ||
    Boolean(env.AAO_OLLAMA_MODEL?.trim());
  if (liveIntent) {
    throw new LiveExecutionError(
      "LIVE_EXECUTION_MODE_REQUIRED",
      "Live provider variables are set. Set AAO_EXECUTION_MODE=live with a complete provider configuration, or AAO_EXECUTION_MODE=fixture to run the synthetic CRM and scripted model.",
    );
  }
  return "fixture";
}

export interface ResolvedLiveProviders {
  readonly identity: LiveProviderIdentity;
  readonly apiKey: string;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) {
    throw new LiveExecutionError(
      "LIVE_EXECUTION_INCOMPLETE",
      `Live execution requires ${key}. Fixture CRM and scripted models are not used as a fallback.`,
    );
  }
  return value;
}

export function resolveLiveProviders(env: NodeJS.ProcessEnv = process.env): ResolvedLiveProviders {
  if (env.AAO_MODEL_PROVIDER?.trim() !== "ollama") {
    throw new LiveExecutionError(
      "LIVE_EXECUTION_INCOMPLETE",
      "Live execution requires AAO_MODEL_PROVIDER=ollama. The scripted model is not a live fallback.",
    );
  }
  const baseUrl = required(env, "AAO_ESPOCRM_BASE_URL").replace(/\/$/, "");
  const apiKey = required(env, "AAO_ESPOCRM_API_KEY");
  const allowlistRaw = required(env, "AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS");
  const allowedAccountIds = allowlistRaw.split(",").map((value) => value.trim()).filter(Boolean);
  if (allowedAccountIds.length === 0) {
    throw new LiveExecutionError(
      "LIVE_EXECUTION_INCOMPLETE",
      "AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS must list the actual CRM record identifiers for this isolated dataset. acc001 is not assumed.",
    );
  }
  const ollamaBase = required(env, "AAO_OLLAMA_BASE_URL").replace(/\/$/, "");
  const ollamaModel = required(env, "AAO_OLLAMA_MODEL");
  const identityBody = {
    schemaVersion: 1 as const,
    executionMode: "live" as const,
    crm: { kind: "espocrm-http" as const, baseUrl },
    model: { kind: "ollama" as const, baseUrl: ollamaBase, model: ollamaModel },
    allowedAccountIds: [...allowedAccountIds].sort(),
  };
  const fingerprint = createHash("sha256").update(JSON.stringify(identityBody)).digest("hex");
  return {
    apiKey,
    identity: { ...identityBody, fingerprint },
  };
}

export function persistLiveProviderIdentity(stateRoot: string, identity: LiveProviderIdentity): void {
  const file = join(stateRoot, "provider-identity.json");
  mkdirSync(stateRoot, { recursive: true });
  if (existsSync(file)) {
    const previous = JSON.parse(readFileSync(file, "utf8")) as LiveProviderIdentity;
    if (previous.fingerprint !== identity.fingerprint) {
      throw new LiveExecutionError(
        "PROVIDER_IDENTITY_MISMATCH",
        "Configured live providers differ from the identity recorded for this durability root. Changing CRM base URL, model target, or allowlist cannot retarget an existing approved operation.",
      );
    }
    return;
  }
  // Several processes may start at once. A rename never shows another one a half-written file.
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, `${JSON.stringify(identity, null, 2)}\n`);
  renameSync(next, file);
}

export function describeLiveIntentKeys(): readonly string[] {
  return LIVE_INTENT_KEYS;
}
