import { isLoopbackHost, type HostedConfig } from "@aao/config";
import type { LoginAttempts } from "@aao/durability";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import * as oidc from "openid-client";
import { AuthError } from "./errors.js";

/**
 * Sign-in with an OpenID Connect provider (ADR-052): discovery, Authorization
 * Code Flow, and PKCE. No type or token of the provider leaves this module.
 * It returns verified claims and forgets the tokens.
 */

const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const CLOCK_TOLERANCE_S = 30;
const TIMEOUT_S = 10;

export type VerifiedClaims = Readonly<Record<string, unknown>> & { readonly sub: string };
export interface CompletedLogin { readonly claims: VerifiedClaims; readonly returnTo: string; readonly tenant?: string }
export interface OidcFlow {
  /** `attemptId` belongs in a cookie of this browser. Only that browser can finish the sign-in. */
  begin(options: { returnTo: string; tenant?: string }): Promise<{ url: string; attemptId: string }>;
  complete(attemptId: string | undefined, query: string): Promise<CompletedLogin>;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const same = (a: string, b: string) => { const [left, right] = [Buffer.from(hash(a)), Buffer.from(hash(b))]; return timingSafeEqual(left, right); };
/** Library errors carry a fixed code. An OAuth error from the provider adds one of the names that the standard defines. */
const codeOf = (error: unknown): string => {
  const { code, error: oauth } = (error ?? {}) as { code?: unknown; error?: unknown };
  return [code, oauth].filter((item): item is string => typeof item === "string" && /^[\w.-]{1,64}$/.test(item)).join(":") || "UNKNOWN";
};
const refused = () => new AuthError("AUTH_SIGN_IN_FAILED", 401, "The sign-in could not be verified. Nobody was signed in. Start again.");

export function createOidcFlow({ config, clientSecret, logins, onRefused = () => undefined, now = Date.now }: { config: HostedConfig; clientSecret?: string; logins: LoginAttempts; /** Gets a fixed code for the operator's log, never a token or a claim. */ onRefused?: (code: string) => void; now?: () => number }): OidcFlow {
  const { issuer, clientId, scopes, signingAlgorithm } = config.oidc;
  // Built from the configured origin, never from a request header.
  const redirectUri = `${config.publicOrigin}/auth/callback`;

  const checked = (value: string | undefined): URL => {
    const url = new URL(value ?? "");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) throw new Error("The provider published an insecure address.");
    return url;
  };
  async function connect() {
    const provider = await oidc.discovery(new URL(issuer), clientId, { id_token_signed_response_alg: signingAlgorithm, [oidc.clockTolerance]: CLOCK_TOLERANCE_S },
      clientSecret ? oidc.ClientSecretBasic(clientSecret) : oidc.None(),
      { timeout: TIMEOUT_S, ...(new URL(issuer).protocol === "http:" ? { execute: [oidc.allowInsecureRequests] } : {}) });
    const metadata = provider.serverMetadata();
    if (metadata.issuer !== issuer) throw new Error("The provider published another issuer.");
    checked(metadata.authorization_endpoint);
    checked(metadata.token_endpoint);
    // An unknown key ID loads the keys again, so a rotated key works at once. Only tokens from the token endpoint get here, so a caller cannot force that.
    return { provider, keys: createRemoteJWKSet(checked(metadata.jwks_uri), { cooldownDuration: 1_000, timeoutDuration: TIMEOUT_S * 1_000 }) };
  }
  let connection: ReturnType<typeof connect> | undefined;
  const connected = async () => {
    connection ??= connect();
    try { return await connection; } catch (error) {
      onRefused(`PROVIDER_UNAVAILABLE:${codeOf(error)}`);
      connection = undefined;
      throw new AuthError("AUTH_PROVIDER_UNAVAILABLE", 503, "The identity provider cannot be reached. Try again later.");
    }
  };

  /** The one place that decides whether an ID token is genuine. The algorithm comes from the configuration, never from the token. */
  async function verify(idToken: string, nonce: string, keys: Awaited<ReturnType<typeof connect>>["keys"]): Promise<VerifiedClaims> {
    const { payload } = await jwtVerify<JWTPayload & { azp?: unknown; nonce?: unknown }>(idToken, keys, {
      algorithms: [signingAlgorithm], issuer, audience: clientId, clockTolerance: CLOCK_TOLERANCE_S,
      requiredClaims: ["iss", "aud", "sub", "exp", "iat", "nonce"], currentDate: new Date(now()),
    });
    if (typeof payload.sub !== "string" || !payload.sub || typeof payload.nonce !== "string" || !same(payload.nonce, nonce)) throw refused();
    if (payload.azp !== undefined ? payload.azp !== clientId : Array.isArray(payload.aud) && payload.aud.length > 1) throw refused();
    return payload as VerifiedClaims;
  }

  return {
    async begin({ returnTo, tenant }) {
      const { provider } = await connected();
      const attemptId = randomBytes(32).toString("base64url");
      const [state, nonce, verifier] = [oidc.randomState(), oidc.randomNonce(), oidc.randomPKCECodeVerifier()];
      await logins.begin({ idHash: hash(attemptId), data: { state, nonce, verifier, returnTo, ...(tenant ? { tenant } : {}) }, expiresAt: now() + ATTEMPT_TTL_MS });
      const url = oidc.buildAuthorizationUrl(provider, {
        redirect_uri: redirectUri, scope: scopes.join(" "), state, nonce, response_type: "code",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
      });
      return { url: url.href, attemptId };
    },
    async complete(attemptId, query) {
      // Taken before anything is checked: a replayed or a wrong answer ends the attempt too.
      const attempt = attemptId ? await logins.take(hash(attemptId)) : undefined;
      if (!attempt?.state || !attempt.nonce || !attempt.verifier) {
        onRefused("NO_SUCH_ATTEMPT");
        throw refused();
      }
      const { provider, keys } = await connected();
      let claims: VerifiedClaims;
      try {
        const tokens = await oidc.authorizationCodeGrant(provider, new URL(`${redirectUri}?${query}`), { expectedState: attempt.state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier, idTokenExpected: true });
        claims = await verify(tokens.id_token!, attempt.nonce, keys);
      } catch (error) {
        onRefused(codeOf(error));
        throw refused();
      }
      return { claims, returnTo: attempt.returnTo ?? "/studio", ...(attempt.tenant ? { tenant: attempt.tenant } : {}) };
    },
  };
}
