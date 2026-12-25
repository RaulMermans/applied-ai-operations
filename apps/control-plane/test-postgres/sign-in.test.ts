import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { Browser, startHosted, type Hosted } from "./hosted.js";
import { CLIENT, type Forge } from "./idp.js";

/** Attack 4 of ADR-052: forged and replayed sign-ins, against a local provider double. */
let hosted: Hosted;
beforeAll(async () => {
  hosted = await startHosted();
  hosted.person("alice", "acme", "requester");
  hosted.idp.state.current = "alice";
});
afterAll(() => hosted?.stop());

const signedIn = async (browser: Browser) => (await browser.studio("/session")).status === 200;
const refused = async (browser: Browser, path: string, status = 401) => {
  const reply = await browser.get(path);
  expect(reply.status).toBe(status);
  expect(reply.text).toContain("You are not signed in");
  expect([...browser.cookies.keys()]).toEqual([]);
  expect(await signedIn(browser)).toBe(false);
};
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

describe("4. sign-in", () => {
  it("uses PKCE, state, and nonce, keeps the cookie from scripts, and stores no token", async () => {
    const browser = new Browser(hosted.origin);
    const start = await browser.get("/auth/login");
    const query = new URL(start.headers.get("location")!).searchParams;
    expect(query.get("code_challenge_method")).toBe("S256");
    for (const name of ["state", "nonce", "code_challenge"]) expect(query.get(name)!.length).toBeGreaterThan(20);
    expect(query.get("redirect_uri")).toBe(`${hosted.origin}/auth/callback`);
    const alice = new Browser(hosted.origin);
    const done = await alice.get(await alice.leave("/studio#/runs"));
    expect(done.headers.get("location")).toBe("/studio#/runs");
    expect(done.headers.getSetCookie().find((cookie) => cookie.startsWith("aao_session="))).toMatch(/; HttpOnly; SameSite=Lax;/);
    expect((await alice.studio("/session")).body).toMatchObject({ boundHost: "hosted-oidc", member: { tenant: { id: "acme", name: "ACME" }, roles: ["requester"], displayName: "alice" }, capabilities: { execute: true, resolveApprovals: false } });
    for (const token of hosted.idp.state.issuedTokens) expect(hosted.server.output).not.toContain(token);
  });

  const forgeries: [string, Forge][] = [
    ["signed with another key", async ({ claims }) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: hosted.idp.kid() }).sign((await generateKeyPair("RS256")).privateKey)],
    ["without a signature (alg none)", async ({ claims }) => `${part({ alg: "none" })}.${part(claims)}.`],
    ["with HS256 and the public key as the secret", async ({ claims }) => {
      const body = `${part({ alg: "HS256", kid: hosted.idp.kid() })}.${part(claims)}`;
      return `${body}.${createHmac("sha256", await hosted.idp.publicPem()).update(body).digest("base64url")}`;
    }],
    ["with changed claims under a genuine signature", async ({ claims, sign }) => { const [head, , signature] = (await sign(claims)).split("."); return `${head}.${part({ ...claims, groups: ["aao-admin"] })}.${signature}`; }],
    ["from another issuer", async ({ claims, sign }) => sign({ ...claims, iss: "https://other.example" })],
    ["for another client", async ({ claims, sign }) => sign({ ...claims, aud: "another-client" })],
    ["for several clients without a named one", async ({ claims, sign }) => sign({ ...claims, aud: [CLIENT.id, "another-client"] })],
    ["for several clients, given to another one", async ({ claims, sign }) => sign({ ...claims, aud: [CLIENT.id, "another-client"], azp: "another-client" })],
    ["that has expired", async ({ claims, sign }) => sign({ ...claims, iat: now() - 7_200, exp: now() - 3_600 })],
    ["without an expiry", async ({ claims, sign }) => sign(Object.fromEntries(Object.entries(claims).filter(([name]) => name !== "exp")))],
    ["that is not valid yet", async ({ claims, sign }) => sign({ ...claims, nbf: now() + 3_600 })],
    ["with the nonce of another sign-in", async ({ claims, sign }) => sign({ ...claims, nonce: "another-nonce" })],
    ["without a subject", async ({ claims, sign }) => sign(Object.fromEntries(Object.entries(claims).filter(([name]) => name !== "sub")))],
  ];
  it.each(forgeries)("refuses an ID token %s", async (_name, forge) => {
    const browser = new Browser(hosted.origin);
    const back = await browser.leave();
    hosted.idp.state.forge = forge;
    await refused(browser, back);
    expect(hosted.idp.state.forge).toBeUndefined();
  });

  it("refuses a wrong state, a replayed answer, another browser's answer, and a wrong PKCE verifier", async () => {
    const wrongState = new Browser(hosted.origin);
    await refused(wrongState, (await wrongState.leave()).replace(/state=[^&]+/, "state=forged"));

    const first = new Browser(hosted.origin);
    const answer = await first.leave();
    const cookies = new Map(first.cookies);
    expect((await first.get(answer)).status).toBe(302);
    const replay = new Browser(hosted.origin);
    for (const [name, value] of cookies) replay.cookies.set(name, value);
    await refused(replay, answer);

    // Someone sends the victim an address that would sign the victim in as the attacker.
    const attacker = new Browser(hosted.origin);
    await refused(new Browser(hosted.origin), await attacker.leave());

    const broken = new Browser(hosted.origin);
    const back = await broken.leave();
    hosted.idp.state.breakVerifier = true;
    try { await refused(broken, back); } finally { hosted.idp.state.breakVerifier = false; }
  });

  it("accepts a rotated key at once, and no token of the old one", async () => {
    await hosted.signIn("alice");
    let old = "";
    const browser = new Browser(hosted.origin);
    const back = await browser.leave();
    hosted.idp.state.forge = async ({ claims, sign }) => { old = await sign(claims); await hosted.idp.rotate(); return old; };
    // The control plane still knows the old key here, so this one may pass. After the rotation is seen, it may not.
    await browser.get(back);
    await new Promise((done) => setTimeout(done, 1_100));
    expect(await signedIn(await hosted.signIn("alice"))).toBe(true);
    const late = new Browser(hosted.origin);
    const lateBack = await late.leave();
    hosted.idp.state.forge = async () => old;
    await refused(late, lateBack);
  });

  it("gives no default tenant and no default role", async () => {
    const claims = hosted.idp.state.people.alice!;
    const cases = { unknownOrg: { org: "org-unknown" }, noOrg: { org: undefined }, twoOrgs: { org: ["org-acme", "org-globex"] }, noRole: { groups: ["staff"] }, noGroups: { groups: undefined }, wrongType: { groups: { admin: true } } };
    for (const [name, over] of Object.entries(cases)) {
      hosted.idp.state.people[name] = { ...claims, ...over };
      hosted.idp.state.current = name;
      const browser = new Browser(hosted.origin);
      await refused(browser, await browser.leave(), 403);
    }
    // A person in two tenants chooses one, and only among those the provider vouches for.
    hosted.idp.state.current = "twoOrgs";
    const browser = new Browser(hosted.origin);
    const start = await browser.get("/auth/login?tenant=globex");
    const provider = await fetch(start.headers.get("location")!, { redirect: "manual" });
    const back = new URL(provider.headers.get("location")!);
    await browser.get(`${back.pathname}${back.search}`);
    expect((await browser.studio("/session")).body.member.tenant.id).toBe("globex");
    hosted.idp.state.current = "alice";
  });

  it("never sends a person to another site after sign-in", async () => {
    for (const target of ["https://evil.example", "//evil.example", "/\\evil.example", "/auth/logout", "/studio#//evil", "javascript:alert(1)"]) {
      const browser = new Browser(hosted.origin);
      const location = (await browser.get(await browser.leave(target))).headers.get("location")!;
      expect(new URL(location, hosted.origin).origin).toBe(hosted.origin);
      expect(location.startsWith("/studio")).toBe(true);
    }
  });

  it("signs out on the server, so a copied cookie is worthless", async () => {
    const alice = await hosted.signIn("alice");
    const copy = new Browser(hosted.origin);
    for (const [name, value] of alice.cookies) copy.cookies.set(name, value);
    expect((await alice.send("POST", "/auth/logout", {}, { "x-aao-studio-csrf": "wrong" })).status).toBe(403);
    expect(await signedIn(copy)).toBe(true);
    expect((await alice.send("POST", "/auth/logout", {})).status).toBe(204);
    expect(await signedIn(copy)).toBe(false);
  });
});

describe("startup", () => {
  it.each([
    ["a missing tenant credential", { ACME_AAO_ESPOCRM_API_KEY: "" }, "ACME_AAO_ESPOCRM_API_KEY is not set"],
    ["a short secret", { AAO_AUTH_SECRET: "short" }, "AAO_AUTH_SECRET must be at least 32 bytes"],
    ["another mode", { AAO_AUTH_MODE: "local" }, "AAO_AUTH_MODE=hosted-oidc"],
  ])("refuses %s, and names the setting without its value", async (_name, env, reason) => {
    const program = hosted.launch(hosted.SERVER, { ...env, AAO_CONTROL_PLANE_PORT: "1" });
    expect(await program.exited).toBe(1);
    expect(program.output).toContain(reason);
    expect(program.output).not.toContain("key-of-");
  });

  it("local Studio refuses to start in hosted mode", async () => {
    const program = hosted.launch("apps/control-plane/dist/server.js");
    expect(await program.exited).toBe(1);
    expect(program.output).not.toContain("TOKEN");
  });

  it("refuses a database role that row-level security does not bind", async () => {
    const { inject } = await import("vitest");
    const program = hosted.launch(hosted.SERVER, { AAO_DATABASE_URL: inject("databaseUrl") });
    expect(await program.exited).toBe(1);
    expect(program.output).toContain("not a superuser");
  });
});
