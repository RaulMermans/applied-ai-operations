import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { isLoopbackHost, loadAuthMode, loadControlPlaneConfig } from "@aao/config";
import { createFileDurabilityStore, isStoreVersionError } from "@aao/durability";
import { inspectProject, projectFile } from "@aao/framework/project";
import { createCanonicalDemoInspectionSource } from "@aao/operator-inspection";
import { buildApp } from "../app.js";
import { createProjectInspectionSource, createProjectStudioAggregation, createStudioHost } from "./project-source.js";
import { createStudioSessionStore } from "./session.js";
import { FRAMEWORK_PIN } from "./pin.js";
import { studioOrigin } from "./origin.js";
import { createStudioOperationRuntime, demoOperationRuntime } from "./operations.js";
import { studioDistRoot } from "./dist-root.js";
import { resolveEvalRoot } from "./evaluations.js";
import { loadRemoteApprovalConfig } from "../remote/config.js";
import { buildRemoteApprovalApp } from "../remote/listener.js";
import { createRemoteApprovals } from "../remote/service.js";

const REMOTE_REQUEST_POLL_MS = 2_000;

export interface StartStudioOptions {
  readonly cwd: string;
  readonly project?: string;
  readonly demo?: boolean;
  readonly port?: number;
  readonly host?: string;
}

/** Another version of AAO owns the project's file store, so Studio must not start beside it (ADR-055). Any other problem is shown by Studio itself. */
function assertProjectStore(projectRoot: string): void {
  try {
    const root = inspectProject(projectRoot, FRAMEWORK_PIN).manifest?.durability?.store.root;
    if (root) createFileDurabilityStore({ root: projectFile(projectRoot, root), access: "readonly" });
  } catch (error) {
    if (isStoreVersionError(error)) throw error;
  }
}

export async function startStudio(options: StartStudioOptions): Promise<{
  close: () => Promise<void>;
  port: number;
  host: string;
  bootstrapToken: string;
  url: string;
}> {
  // Local tokens must never answer for an installation that was set up for sign-in.
  if (loadAuthMode(process.env) === "hosted-oidc") throw new Error("AAO_AUTH_MODE=hosted-oidc needs the hosted server. Studio does not start with local tokens.");
  const config = loadControlPlaneConfig({
    ...process.env,
    ...(options.host ? { AAO_CONTROL_PLANE_HOST: options.host } : {}),
    ...(options.port !== undefined ? { AAO_CONTROL_PLANE_PORT: String(options.port) } : {}),
  });
  if (!isLoopbackHost(config.host)) {
    throw new Error("Studio binds loopback only.");
  }
  const demo = options.demo === true || options.project === undefined;
  const projectRoot = options.project ? resolve(options.cwd, options.project) : undefined;
  const operations = demo ? demoOperationRuntime() : await createStudioOperationRuntime(projectRoot!);
  const { backend } = operations;
  if (projectRoot && !backend) assertProjectStore(projectRoot);
  const inspectionSource = demo
    ? await createCanonicalDemoInspectionSource({ includeExtendedRuns: true })
    : createProjectInspectionSource(projectRoot!, undefined, backend);
  const allowedOrigin = studioOrigin(config.host, config.port);
  // A demonstration never sends or accepts a remote decision, whatever the environment says.
  const remoteConfig = demo ? undefined : loadRemoteApprovalConfig(process.env);
  if (remoteConfig?.port === config.port) throw new Error("AAO_REMOTE_APPROVAL_PORT must differ from the Studio port.");
  const remote = remoteConfig
    ? createRemoteApprovals({ config: remoteConfig, operations, studio: createProjectStudioAggregation(projectRoot!, undefined, backend), studioUrl: `${allowedOrigin}/studio` })
    : undefined;
  const studio = createStudioHost({
    mode: demo ? "demo" : "project",
    ...(projectRoot ? { projectRoot } : {}),
    evalRoot: resolveEvalRoot(options.cwd),
    inspectionSource,
    operations,
    ...(remote ? { remote } : {}),
    allowedOrigin,
  });
  const sessions = createStudioSessionStore();
  const printIdentity = (label: string, id: string, authority: "execute" | "review", hostEntry: string) => {
    const token = randomBytes(32).toString("hex");
    sessions.addCredential({
      token,
      oneTime: false,
      identity: { principal: { id, type: "user" }, authority, hostEntry },
    });
    process.stdout.write(`AAO_STUDIO_${label}_TOKEN=${token}\n`);
    process.stdout.write(`AAO_STUDIO_${label}_ID=${id}\n`);
  };
  const app = buildApp({
    inspectionSource,
    studio,
    studioSessions: sessions,
    studioDistRoot: studioDistRoot(options.cwd),
  });
  await app.listen({ host: config.host, port: config.port });
  const remoteApp = remote ? buildRemoteApprovalApp(remote) : undefined;
  if (remoteApp) {
    try {
      await remoteApp.listen({ host: "127.0.0.1", port: remote!.port });
    } catch (error) {
      await app.close();
      throw error;
    }
  }
  // Workers reach the waitpoint in their own process, so this process looks for Approvals that nobody was asked about yet.
  let sending: Promise<void> | undefined;
  const sender = remote && backend
    ? setInterval(() => { sending ??= remote.sendWaiting().finally(() => { sending = undefined; }); }, REMOTE_REQUEST_POLL_MS)
    : undefined;
  const url = `${allowedOrigin}/studio`;
  process.stdout.write(`AAO Studio (${demo ? "demonstration fixtures" : "trusted local project"})\n`);
  process.stdout.write(`Open ${url}\n`);
  process.stdout.write("Paste a process-issued token into Studio. Tokens are never placed in the URL, browser storage, or logs.\n");
  process.stdout.write("The viewer bootstrap token is one-time. Requester and reviewer tokens are process-scoped, revocable, and host-attested.\n");
  process.stdout.write(`AAO_STUDIO_OPERATOR_TOKEN=${sessions.bootstrapToken}\n`);
  process.stdout.write("AAO_STUDIO_OPERATOR_TOKEN is inspection-only (local.studio.viewer).\n");
  if (operations.capability.requester) {
    printIdentity("REQUESTER", operations.capability.requester.id, "execute", operations.capability.requester.hostEntry);
  }
  if (operations.capability.reviewer) {
    printIdentity("REVIEWER", operations.capability.reviewer.id, "review", operations.capability.reviewer.hostEntry);
  }
  if (remote) {
    process.stdout.write(`Remote approvals listen on http://127.0.0.1:${remote.port} for ${remote.publicOrigin}. Expose only this port. Never expose Studio.\n`);
  }
  if (backend) {
    process.stdout.write(`Durable backend: ${backend.kind}. Studio queues work. Start at least one worker to run it.\n`);
  }
  if (!operations.capability.enabled) {
    process.stdout.write(`AAO_STUDIO_OPERATIONS_DISABLED=${operations.capability.reason}\n`);
  }
  return {
    port: config.port,
    host: config.host,
    bootstrapToken: sessions.bootstrapToken,
    url,
    close: async () => { clearInterval(sender); await sending; await remoteApp?.close(); await app.close(); await operations.close?.(); },
  };
}
