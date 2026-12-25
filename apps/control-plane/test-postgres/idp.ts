import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT, exportJWK, exportSPKI, generateKeyPair, type CryptoKey, type JWK, type JWTPayload } from "jose";

/**
 * A local OpenID provider for the sign-in tests (ADR-052). It checks what a
 * real one checks: client, redirect address, one-time code, and PKCE. It is
 * a test double, so nothing here is evidence about a real provider.
 */
export type Forge = (genuine: { claims: JWTPayload; sign: (claims: JWTPayload, alg?: string) => Promise<string> }) => Promise<string>;
export const CLIENT = { id: "aao-test", secret: "client-secret-of-the-double" };

export async function startIdentityProvider() {
  const state = {
    people: {} as Record<string, JWTPayload>,
    /** Who the provider's own login page would show. */
    current: "",
    /** Replaces the next ID token. */
    forge: undefined as Forge | undefined,
    /** Changes the PKCE verifier that arrives, as if someone else had started the sign-in. */
    breakVerifier: false,
    authorizations: [] as Record<string, string>[],
    issuedTokens: [] as string[],
  };
  let key: { kid: string; privateKey: CryptoKey; publicKey: CryptoKey; jwk: JWK };
  const rotate = async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
    const kid = randomBytes(4).toString("hex");
    key = { kid, privateKey, publicKey, jwk: { ...await exportJWK(publicKey), kid, use: "sig", alg: "RS256" } };
  };
  await rotate();
  const codes = new Map<string, Record<string, string> & { person: string }>();
  let issuer = "";

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, issuer);
      const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
      if (url.pathname === "/.well-known/openid-configuration") {
        return json(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] });
      }
      if (url.pathname === "/jwks") return json(200, { keys: [key.jwk] });
      if (url.pathname === "/authorize") {
        const query = Object.fromEntries(url.searchParams);
        state.authorizations.push(query);
        if (query.client_id !== CLIENT.id || query.response_type !== "code" || query.code_challenge_method !== "S256" || !query.code_challenge || !state.people[state.current]) return json(400, { error: "invalid_request" });
        const code = randomBytes(16).toString("hex");
        codes.set(code, { ...query, person: state.current });
        const back = new URL(query.redirect_uri!);
        back.search = new URLSearchParams({ code, state: query.state! }).toString();
        return response.writeHead(302, { location: back.href }).end();
      }
      if (url.pathname === "/token") {
        let body = "";
        for await (const chunk of request) body += String(chunk);
        const form = Object.fromEntries(new URLSearchParams(body));
        const asked = codes.get(form.code ?? "");
        codes.delete(form.code ?? "");
        const verifier = state.breakVerifier ? `x${form.code_verifier}` : form.code_verifier ?? "";
        // RFC 6749: both parts are form-encoded before they are joined.
        const client = Buffer.from((request.headers.authorization ?? "").replace("Basic ", ""), "base64").toString().split(":").map(decodeURIComponent);
        if (client[0] !== CLIENT.id || client[1] !== CLIENT.secret) return json(401, { error: "invalid_client" });
        if (!asked || asked.redirect_uri !== form.redirect_uri || createHash("sha256").update(verifier).digest("base64url") !== asked.code_challenge) return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const claims: JWTPayload = { iss: issuer, aud: CLIENT.id, iat: now, exp: now + 300, nonce: asked.nonce, ...state.people[asked.person] };
        const sign = (value: JWTPayload, alg = "RS256") => new SignJWT(value).setProtectedHeader({ alg, kid: key.kid }).sign(key.privateKey);
        const forge = state.forge;
        state.forge = undefined;
        const token = forge ? await forge({ claims, sign }) : await sign(claims);
        state.issuedTokens.push(token);
        return json(200, { access_token: randomBytes(16).toString("hex"), token_type: "Bearer", expires_in: 300, id_token: token });
      }
      return json(404, {});
    })().catch(() => response.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer, state, rotate,
    /** What anyone can download. The classic confusion attack uses it as an HMAC secret. */
    publicPem: () => exportSPKI(key.publicKey), kid: () => key.kid,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
export type IdentityProvider = Awaited<ReturnType<typeof startIdentityProvider>>;
