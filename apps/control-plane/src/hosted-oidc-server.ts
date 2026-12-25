#!/usr/bin/env node
import { resolve } from "node:path";
import { loadAuthMode, loadControlPlaneConfig } from "@aao/config";
import { buildHostedOidcApp } from "./auth/hosted-app.js";
import { studioDistRoot } from "./studio/dist-root.js";

const REMOTE_REQUEST_POLL_MS = 2_000;
const log = (event: string, extra: Record<string, unknown> = {}) => process.stdout.write(`${JSON.stringify({ service: "aao-control-plane", event, ...extra })}\n`);

/** Entry point of hosted mode (ADR-052). A TLS proxy belongs in front of it. */
async function main(): Promise<void> {
  if (loadAuthMode(process.env) !== "hosted-oidc") throw new Error("This server runs only with AAO_AUTH_MODE=hosted-oidc.");
  const root = process.env.AAO_PROJECT_ROOT;
  if (!root) throw new Error("AAO_PROJECT_ROOT is not set.");
  const dist = studioDistRoot(process.cwd());
  if (!dist) throw new Error("Studio assets have not been built.");
  const { host, port } = loadControlPlaneConfig(process.env);
  const hosted = await buildHostedOidcApp({ root: resolve(root), env: process.env, studioDistRoot: dist, onDatabaseError: (code) => log("database_error", { code }), onSignInRefused: (code) => log("sign_in_refused", { code }) });
  await hosted.app.listen({ host, port });
  let sending: Promise<void> | undefined;
  const sender = setInterval(() => { sending ??= hosted.sendWaiting().catch(() => undefined).finally(() => { sending = undefined; }); }, REMOTE_REQUEST_POLL_MS);
  log("started", { mode: "hosted-oidc", host, port });

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    clearInterval(sender);
    void Promise.resolve(sending).then(() => hosted.close()).then(() => process.exit(0), () => process.exit(1));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((error: unknown) => {
  // Our own startup errors name a setting and never its value. A driver or network error has a code instead.
  const reason = error instanceof Error && !("code" in error && typeof error.code === "string" && !error.code.startsWith("DURAB")) ? error.message : `error ${String((error as { code?: unknown }).code)}`;
  console.error(JSON.stringify({ service: "aao-control-plane", event: "startup_failed", reason }));
  process.exit(1);
});
