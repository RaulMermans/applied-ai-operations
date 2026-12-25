import { isIP } from "node:net";
import { requiredVariable, type EnvRecord, type HostedTenant } from "@aao/config";

export type RemoteApprovalFormat = "webhook" | "slack";

export interface RemoteApprovalConfig {
  /** Signs approval links. It never leaves this process. */
  readonly tokenSecret: string;
  /** Origin that reviewers reach, for example a tunnel to the local port. */
  readonly publicOrigin: string;
  readonly port: number;
  readonly ttlMinutes: number;
  readonly webhookUrl: string;
  readonly format: RemoteApprovalFormat;
  /** Signs outbound generic webhooks. The receiver holds it, so it must differ from `tokenSecret`. */
  readonly webhookSecret?: string;
}

const MIN_SECRET_BYTES = 32;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function fail(message: string): never {
  throw new Error(`Remote approvals are misconfigured: ${message}`);
}

function secret(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name] ?? "";
  if (Buffer.byteLength(value) < MIN_SECRET_BYTES) fail(`${name} must be at least ${MIN_SECRET_BYTES} bytes.`);
  return value;
}

function safeUrl(env: NodeJS.ProcessEnv, name: string): URL {
  let url: URL;
  try { url = new URL(env[name] ?? ""); } catch { return fail(`${name} must be a URL.`); }
  if (url.username || url.password) fail(`${name} must not contain credentials.`);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) fail(`${name} must use https unless it is a loopback address.`);
  return url;
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max) fail(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}

/** Off unless `AAO_REMOTE_APPROVAL_PUBLIC_URL` is set. Once it is, every other setting must be valid or Studio does not start. */
export function loadRemoteApprovalConfig(env: NodeJS.ProcessEnv): RemoteApprovalConfig | undefined {
  if (!env.AAO_REMOTE_APPROVAL_PUBLIC_URL) return undefined;
  const publicUrl = safeUrl(env, "AAO_REMOTE_APPROVAL_PUBLIC_URL");
  if (publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) fail("AAO_REMOTE_APPROVAL_PUBLIC_URL must be an origin without a path.");
  if (isIP(publicUrl.hostname) && !LOOPBACK.has(publicUrl.hostname)) fail("AAO_REMOTE_APPROVAL_PUBLIC_URL must use a host name.");
  const format = env.AAO_REMOTE_APPROVAL_FORMAT || "webhook";
  if (format !== "webhook" && format !== "slack") return fail("AAO_REMOTE_APPROVAL_FORMAT must be webhook or slack.");
  const tokenSecret = secret(env, "AAO_REMOTE_APPROVAL_SECRET");
  const webhookSecret = format === "webhook" ? secret(env, "AAO_REMOTE_APPROVAL_WEBHOOK_SECRET") : undefined;
  if (webhookSecret === tokenSecret) fail("AAO_REMOTE_APPROVAL_WEBHOOK_SECRET must differ from AAO_REMOTE_APPROVAL_SECRET.");
  return {
    tokenSecret,
    publicOrigin: publicUrl.origin,
    port: integer(env, "AAO_REMOTE_APPROVAL_PORT", 4100, 1, 65_535),
    ttlMinutes: integer(env, "AAO_REMOTE_APPROVAL_TTL_MINUTES", 60, 1, 1_440),
    webhookUrl: safeUrl(env, "AAO_REMOTE_APPROVAL_WEBHOOK_URL").href,
    format,
    ...(webhookSecret ? { webhookSecret } : {}),
  };
}

/** The remote approval settings of one hosted tenant (ADR-052). Links open on the installation's own origin. */
export function tenantRemoteConfig(tenant: HostedTenant, env: EnvRecord, shared: { tokenSecret: string; publicOrigin: string }): RemoteApprovalConfig | undefined {
  const settings = tenant.remoteApprovals;
  if (!settings) return undefined;
  return {
    ...shared, port: 0, format: settings.format, ttlMinutes: settings.ttlMinutes,
    webhookUrl: safeUrl(env, settings.webhookUrl).href,
    ...(settings.format === "webhook" ? { webhookSecret: requiredVariable(env, settings.webhookSecret!, MIN_SECRET_BYTES) } : {}),
  };
}
