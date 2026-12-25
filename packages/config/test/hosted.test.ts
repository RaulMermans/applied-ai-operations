import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigValidationError, loadAuthMode, loadHostedInstallation, parseHostedConfig } from "../src/index.js";

const example = readFileSync(fileURLToPath(new URL("../../../examples/account-qualification/hosted.example.json", import.meta.url)), "utf8");
type Edit = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const edited = (change: (value: Edit) => void) => { const value = JSON.parse(example) as Edit; change(value); return JSON.stringify(value); };
let folder: string | undefined;
afterEach(() => { if (folder) rmSync(folder, { recursive: true, force: true }); folder = undefined; });

describe("hosted configuration", () => {
  it("accepts the documented example", () => {
    // Nobody has agreed to an export of corrections until the operator says so.
    expect(parseHostedConfig(example)).toMatchObject({ oidc: { scopes: ["openid", "profile", "email"] }, tenants: [{ id: "acme", correctionsExport: false }] });
  });

  it("accepts the example of issue triage", () => {
    expect(parseHostedConfig(readFileSync(fileURLToPath(new URL("../../../examples/issue-triage/hosted.example.json", import.meta.url)), "utf8")).tenants).toHaveLength(1);
  });

  it.each<[string, (value: Edit) => void, string]>([
    ["the local tenant", (v) => { v.tenants[0].id = "default"; }, "tenant of local mode"],
    ["an ID that would break a key or a cookie", (v) => { v.tenants[0].id = "a.b"; }, "tenants.0.id"],
    ["two tenants with one claim", (v) => { v.tenants.push({ ...v.tenants[0], id: "other" }); }, "same claim"],
    ["no tenant", (v) => { v.tenants = []; }, "tenants"],
    ["an insecure provider", (v) => { v.oidc.issuer = "http://login.example.com"; }, "https"],
    ["an insecure public address", (v) => { v.publicOrigin = "http://aao.example.com"; }, "https"],
    ["a public address with a path", (v) => { v.publicOrigin = "https://aao.example.com/x"; }, "without a path"],
    ["a symmetric algorithm", (v) => { v.oidc.signingAlgorithm = "HS256"; }, "signingAlgorithm"],
    ["no signature", (v) => { v.oidc.signingAlgorithm = "none"; }, "signingAlgorithm"],
    ["scopes without openid", (v) => { v.oidc.scopes = ["profile"]; }, "openid"],
    ["an unknown field", (v) => { v.oidc.skipIssuerCheck = true; }, "skipIssuerCheck"],
    ["a webhook without a secret", (v) => { delete v.tenants[0].remoteApprovals.webhookSecret; }, "webhookSecret"],
  ])("refuses %s", (_name, change, reason) => {
    expect(() => parseHostedConfig(edited(change))).toThrow(reason);
  });

  it("does not repeat a secret that someone put where a variable name belongs", () => {
    const source = edited((v) => { v.oidc.clientSecret = "sk-live-secret"; });
    expect(() => parseHostedConfig(source)).toThrow(ConfigValidationError);
    try { parseHostedConfig(source); } catch (error) { expect((error as Error).message).not.toContain("sk-live-secret"); }
  });

  it("gives a tenant only what is mapped for it, and fails when a value is missing", () => {
    folder = mkdtempSync(join(tmpdir(), "aao-hosted-config-"));
    const file = join(folder, "hosted.json");
    writeFileSync(file, edited((v) => { v.tenants[0].environment = { AAO_ESPOCRM_API_KEY: "ACME_KEY" }; }));
    const env = { AAO_AUTH_MODE: "hosted-oidc", AAO_HOSTED_CONFIG: file, AAO_DATABASE_URL: "postgres://x", ACME_KEY: "k", AAO_ESPOCRM_API_KEY: "operator-wide", PATH: "/bin" };
    expect(loadHostedInstallation(env).environments.get("acme")).toEqual({ AAO_ESPOCRM_API_KEY: "k" });
    expect(() => loadHostedInstallation({ ...env, ACME_KEY: "" })).toThrow("ACME_KEY is not set.");
    expect(() => loadHostedInstallation({ ...env, AAO_AUTH_MODE: "local" })).toThrow("AAO_AUTH_MODE");
    expect(() => loadHostedInstallation({ ...env, AAO_HOSTED_CONFIG: join(folder!, "none") })).toThrow("cannot be read");
  });
});

describe("sign-in mode", () => {
  it("is local unless it is set, and never guesses", () => {
    expect([loadAuthMode({}), loadAuthMode({ AAO_HOSTED_DEMO: "1" }), loadAuthMode({ AAO_AUTH_MODE: "hosted-oidc", AAO_HOSTED_DEMO: "1" })]).toEqual(["local", "hosted-demo", "hosted-oidc"]);
    expect(() => loadAuthMode({ AAO_AUTH_MODE: "oidc" })).toThrow("AAO_AUTH_MODE must be");
  });
});
