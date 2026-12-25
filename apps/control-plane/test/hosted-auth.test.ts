import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseHostedConfig, type HostedConfig } from "@aao/config";
import { MEMBER_ROLES } from "@aao/durability";
import { actorIdOf, authoritiesOf, membershipOf } from "../src/auth/rbac.js";
import { safeReturn } from "../src/auth/routes.js";
import { createSessionManager, deriveKey } from "../src/auth/sessions.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const tenant = (id: string) => ({ id, name: id, claim: `org-${id}`, roles: { viewer: ["v"], requester: ["q"], reviewer: ["r"], admin: ["a"] } });
const config: HostedConfig = parseHostedConfig(JSON.stringify({
  schemaVersion: 1, publicOrigin: "https://aao.example", tenants: [tenant("acme"), tenant("globex")],
  oidc: { issuer: "https://idp.example", clientId: "aao", tenantClaim: "https://aao.example/org", rolesClaim: "realm_access.roles" },
}));
const claims = (org: unknown, roles: unknown) => ({ sub: "s1", "https://aao.example/org": org, realm_access: { roles } });
const codeOf = (act: () => unknown) => { try { act(); return undefined; } catch (error) { return (error as { code?: string }).code; } };

describe("roles", () => {
  it("keeps starting, deciding, and administration apart", () => {
    expect(Object.fromEntries(MEMBER_ROLES.map((role) => [role, authoritiesOf([role])]))).toEqual({ viewer: ["inspect"], requester: ["execute", "inspect"], reviewer: ["review", "inspect"], admin: ["inspect"] });
    expect(authoritiesOf([])).toEqual([]);
  });

  it("reads tenant and roles from verified claims, with no default", () => {
    expect(membershipOf(config, claims("org-acme", ["q", "r", "other"]))).toMatchObject({ tenant: { id: "acme" }, roles: ["requester", "reviewer"] });
    expect(membershipOf(config, claims(["org-acme", "org-globex"], "v"), "globex")).toMatchObject({ tenant: { id: "globex" }, roles: ["viewer"] });
    for (const [org, roles, requested, code] of [
      ["org-other", ["q"], undefined, "AUTH_NO_TENANT"], [undefined, ["q"], undefined, "AUTH_NO_TENANT"], ["org-acme", ["q"], "globex", "AUTH_NO_TENANT"], ["acme", ["q"], undefined, "AUTH_NO_TENANT"],
      [["org-acme", "org-globex"], ["q"], undefined, "AUTH_CHOOSE_TENANT"], ["org-acme", ["Q"], undefined, "AUTH_NO_ROLE"], ["org-acme", undefined, undefined, "AUTH_NO_ROLE"], ["org-acme", { 0: "a" }, undefined, "AUTH_NO_ROLE"],
    ] as const) expect(codeOf(() => membershipOf(config, claims(org, roles), requested))).toBe(code);
  });

  it("identifies a person by issuer and subject, never by email", () => {
    expect(actorIdOf("https://a", "bc")).not.toBe(actorIdOf("https://ab", "c"));
    expect(membershipOf(config, { ...claims("org-acme", ["q"]), email: "x@y" }).actorId).toBe(actorIdOf("https://idp.example", "s1"));
  });
});

describe("sessions", () => {
  it("binds the cookie to HTTPS and one host, and gives every purpose its own key", () => {
    const secret = "s".repeat(40);
    const secure = createSessionManager({ secret, publicOrigin: "https://aao.example" });
    expect(secure.loginCookie("x")).toBe("__Host-aao_login=x; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure");
    expect(createSessionManager({ secret, publicOrigin: "http://127.0.0.1:4000" }).loginCookie("x")).not.toContain("Secure");
    expect(new Set(["session-cookie", "session-csrf", "remote-approval"].map((purpose) => deriveKey(secret, purpose))).size).toBe(3);
  });

  it("asks no database about a cookie that it did not sign", async () => {
    const sessions = createSessionManager({ secret: "s".repeat(40), publicOrigin: "https://aao.example" });
    for (const value of ["", "a.b", "acme.id.", "acme.id.c2ln", "acme.id.sig.more"]) {
      expect(await sessions.read(`__Host-aao_session=${value}`, () => { throw new Error("asked"); })).toBeUndefined();
    }
  });

  it("returns only to Studio or an approval", () => {
    for (const good of ["/studio", "/approve", "/studio#/runs/run.1", "/studio#/audit"]) expect(safeReturn(good)).toBe(good);
    for (const bad of [undefined, 1, "", "https://evil.example", "//evil.example", "/\\evil", "/approve?token=x", "/approve#x", "/studio\r\nset-cookie:x", "/studio#/a b", `/studio#/${"a".repeat(400)}`]) expect(safeReturn(bad)).toBe("/studio");
  });
});

describe("dependency boundary (ADR-039, ADR-052)", () => {
  const manifest = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, Record<string, string> | undefined>;
  it("only the control plane declares the sign-in libraries, at exact versions", () => {
    for (const group of ["packages", "apps", "examples"]) for (const name of readdirSync(join(root, group))) {
      let found: ReturnType<typeof manifest>;
      try { found = manifest(join(root, group, name, "package.json")); } catch { continue; }
      const auth = Object.entries({ ...found.dependencies, ...found.devDependencies, ...found.peerDependencies }).filter(([item]) => ["jose", "openid-client"].includes(item));
      expect(Object.fromEntries(auth), `${group}/${name}`).toEqual(`${group}/${name}` === "apps/control-plane" ? { jose: "6.3.1", "openid-client": "6.9.1" } : {});
    }
  });

  it("local Studio and the public demo load no sign-in library and no database driver", () => {
    const source = join(root, "apps/control-plane/src");
    const [seen, external] = [new Set<string>(), new Set<string>()];
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:from|import\()\s*"([^"]+)"/g)) {
        if (spec!.startsWith(".")) visit(resolve(dirname(file), spec!.replace(/\.js$/, ".ts"))); else external.add(spec!);
      }
    };
    for (const entry of ["server.ts", "hosted-server.ts", "studio/start.ts"]) visit(join(source, entry));
    expect([...external].filter((name) => /^(jose|openid-client|pg|@aao\/durability-postgres)/.test(name))).toEqual([]);
    expect([...seen].map((file) => relative(source, file)).filter((file) => file.startsWith("auth/"))).toEqual([]);
  });
});
