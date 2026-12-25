import { readFileSync } from "node:fs";
import { z } from "zod";
import { isLoopbackHost } from "./control-plane.js";
import type { EnvRecord } from "./env.js";
import { ConfigValidationError } from "./errors.js";

/**
 * The operator's file for a hosted installation (ADR-052). It names people's
 * claims and tenants. It never holds a secret: it names the environment
 * variables that do. The control plane and the workers read the same file.
 */

const variable = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/, "must be the name of an environment variable");
const claimValue = z.string().min(1).max(256);
const claimValues = z.array(claimValue).max(64).default([]);
const text = z.string().min(1).max(200);

const tenant = z.object({
  id: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "use lower-case letters, digits, and single hyphens").max(63).refine((id) => id !== "default", "'default' is the tenant of local mode"),
  name: text,
  /** The value of the tenant claim that means this tenant. */
  claim: claimValue,
  /** Which values of the role claim give which AAO role. A person without any of them cannot sign in. */
  roles: z.object({ viewer: claimValues, requester: claimValues, reviewer: claimValues, admin: claimValues }).strict(),
  /** What this tenant's project host sees as its environment: its own variable name, and the operator's variable that holds the value. */
  environment: z.record(variable, variable).default({}),
  /** Whether an operator may export this tenant's corrected proposals as test cases (ADR-053). They hold its business data. */
  correctionsExport: z.boolean().default(false),
  remoteApprovals: z.object({ format: z.enum(["webhook", "slack"]), webhookUrl: variable, webhookSecret: variable.optional(), ttlMinutes: z.number().int().min(1).max(1_440).default(60) }).strict()
    .refine((value) => value.format === "slack" || value.webhookSecret, "a webhook needs webhookSecret").optional(),
}).strict();

const httpsUrl = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash && (url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname)));
  } catch { return false; }
}, "must be an https URL without credentials, query, or fragment. Only a loopback address may use http");

const HostedConfigSchema = z.object({
  schemaVersion: z.literal(1),
  /** The one address people use. It is never taken from a request. */
  publicOrigin: httpsUrl.refine((value) => { try { return new URL(value).origin === value; } catch { return false; } }, "must be an origin without a path"),
  oidc: z.object({
    issuer: httpsUrl,
    clientId: text,
    /** The variable with the client secret. Leave it out for a public client, which PKCE protects. */
    clientSecret: variable.optional(),
    scopes: z.array(z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/)).max(20).default(["openid", "profile", "email"]).refine((scopes) => scopes.includes("openid"), "must include openid"),
    /** The only accepted signature algorithm of an ID token. What the token itself says is never trusted. */
    signingAlgorithm: z.enum(["RS256", "PS256", "ES256", "EdDSA"]).default("RS256"),
    tenantClaim: text,
    rolesClaim: text,
  }).strict(),
  tenants: z.array(tenant).min(1).max(100),
}).strict().superRefine((value, context) => {
  for (const key of ["id", "claim"] as const) {
    if (new Set(value.tenants.map((item) => item[key])).size !== value.tenants.length) context.addIssue({ code: "custom", path: ["tenants"], message: `two tenants have the same ${key}` });
  }
});
export type HostedConfig = z.infer<typeof HostedConfigSchema>;
export type HostedTenant = HostedConfig["tenants"][number];

export function parseHostedConfig(source: string): HostedConfig {
  let value: unknown;
  try { value = JSON.parse(source); } catch { throw new ConfigValidationError("The hosted configuration is not valid JSON."); }
  const parsed = HostedConfigSchema.safeParse(value);
  if (!parsed.success) throw new ConfigValidationError(`Invalid hosted configuration: ${parsed.error.issues.map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

/** Reads a variable that the configuration names. The message holds the name and never the value. */
export function requiredVariable(env: EnvRecord, name: string, minimumBytes = 1): string {
  const value = env[name] ?? "";
  if (Buffer.byteLength(value) < minimumBytes) throw new ConfigValidationError(minimumBytes > 1 ? `${name} must be at least ${minimumBytes} bytes.` : `${name} is not set.`);
  return value;
}

/**
 * The environment one tenant's host may see: only what the configuration maps
 * for that tenant. Nothing is inherited, so a missing entry is an error in
 * that tenant and never another tenant's credential.
 */
export function tenantEnvironment(tenant: HostedTenant, env: EnvRecord): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(Object.entries(tenant.environment).map(([name, source]) => [name, requiredVariable(env, source)])));
}

export const AUTH_MODES = ["local", "hosted-demo", "hosted-oidc"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

/**
 * How this installation authenticates people. Each server entry serves one
 * mode and refuses to start in another, so a hosted process can never fall
 * back to local tokens.
 */
export function loadAuthMode(env: EnvRecord): AuthMode {
  const value = env.AAO_AUTH_MODE || (env.AAO_HOSTED_DEMO === "1" ? "hosted-demo" : "local");
  if (!(AUTH_MODES as readonly string[]).includes(value)) throw new ConfigValidationError(`AAO_AUTH_MODE must be ${AUTH_MODES.join(", ")}.`);
  return value as AuthMode;
}

/** Everything a hosted process needs before it opens a connection. It throws if any of it is missing. */
export interface HostedInstallation {
  readonly config: HostedConfig;
  readonly databaseUrl: string;
  /** Overrides the project's own ID as the database scope. */
  readonly databaseProjectId?: string;
  readonly environments: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

export function loadHostedInstallation(env: EnvRecord): HostedInstallation {
  if (loadAuthMode(env) !== "hosted-oidc") throw new ConfigValidationError("AAO_AUTH_MODE=hosted-oidc is required.");
  let source: string;
  const file = requiredVariable(env, "AAO_HOSTED_CONFIG");
  try { source = readFileSync(file, "utf8"); } catch { throw new ConfigValidationError("The file named by AAO_HOSTED_CONFIG cannot be read."); }
  const config = parseHostedConfig(source);
  const databaseProjectId = env.AAO_DATABASE_PROJECT_ID?.trim();
  return {
    config,
    databaseUrl: requiredVariable(env, "AAO_DATABASE_URL"),
    ...(databaseProjectId ? { databaseProjectId } : {}),
    environments: new Map(config.tenants.map((item) => [item.id, tenantEnvironment(item, env)])),
  };
}
