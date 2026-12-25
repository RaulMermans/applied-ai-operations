import { createAAO, createFileDurabilityStore, defineGovernance, defineModelPolicy, type DurableBackend, type Principal } from "@aao/framework";
import type { ProjectHostContext, ProjectParticipant } from "@aao/framework/project";
import { GITHUB_APPLY_TRIAGE_TOOL_REF, createGitHubIssuesHttpProvider, createGitHubIssuesTools } from "@aao/integration-github-issues";
import { createAuditRecorder, createFileAuditStore, createFileTraceStore, createTraceRecorder } from "@aao/observability";
import { join } from "node:path";
import { persistLiveProviderIdentity, resolveLiveProviders, resolveTriageExecutionMode } from "./execution-mode.js";
import { triageExecutors } from "./executors.js";
import { createFixtureGitHub, type FixtureGitHub } from "./fixture-github.js";
import { createLiveTriageAdapter } from "./live-model.js";
import { ASSESS_POLICY_REF } from "./model-request.js";
import { createScriptedTriageAdapter } from "./scripted-model.js";

export const TRIAGER: Principal = { id: "demo.triager", type: "user" };
export const MAINTAINER: Principal = { id: "demo.maintainer", type: "user" };

export const registrations = ["issue-triage", "issue-triage-auto-resume"].map((id) => ({ id, version: "1.0.0", source: `workflows/${id}.yaml` }));

const ROLE_OF = { requester: "triager", reviewer: "maintainer" } as const;
/** AAO says who takes part and in which role. What a role may do is decided here. */
const governanceFor = (participants: readonly ProjectParticipant[]) => defineGovernance({
  actors: participants.map((item) => item.principal),
  roles: [
    { id: "triager", version: "1.0.0", permissionClasses: ["read_only", "write_draft", "external_side_effect"] },
    { id: "maintainer", version: "1.0.0", permissionClasses: ["read_only"] },
  ],
  bindings: participants.flatMap(({ principal, roles }) => roles.map((role) => ({ id: `${principal.id}.${ROLE_OF[role]}`, actorId: principal.id, roleId: ROLE_OF[role], status: "active" }))),
  policies: [],
});
const LOCAL_PARTICIPANTS: readonly ProjectParticipant[] = [{ principal: TRIAGER, roles: ["requester"] }, { principal: MAINTAINER, roles: ["reviewer"] }];

export interface TriageHostOptions {
  principal: Principal;
  fixture?: FixtureGitHub;
  stateRoot?: string;
  env?: NodeJS.ProcessEnv;
  /** A shared backend replaces the local files for Run state, Approvals, Trace, and Audit. */
  backend?: DurableBackend;
  /** Who takes part. Without it, the two local demonstration identities. */
  participants?: readonly ProjectParticipant[];
}

function providersFor(env: NodeJS.ProcessEnv, stateRoot: string, fixture: FixtureGitHub | undefined) {
  if (resolveTriageExecutionMode(env) === "fixture") {
    return { github: (fixture ?? createFixtureGitHub(env.AAO_FIXTURE_GITHUB_STATE)).provider, model: createScriptedTriageAdapter(), identity: { provider: "scripted", model: "scripted-triage" } };
  }
  const { identity, token, modelApiKey } = resolveLiveProviders(env);
  const github = createGitHubIssuesHttpProvider({ token, allowedRepositories: identity.github.allowedRepositories, baseUrl: identity.github.apiUrl });
  persistLiveProviderIdentity(stateRoot, identity);
  return { github, model: createLiveTriageAdapter(identity.model, modelApiKey), identity: { provider: identity.model.kind, model: identity.model.model } };
}

function persistence(stateRoot: string, backend: DurableBackend | undefined) {
  if (backend) return { durability: { store: backend.store }, trace: backend.trace, audit: backend.audit };
  return {
    durability: { store: createFileDurabilityStore({ root: stateRoot }) },
    trace: createTraceRecorder({ store: createFileTraceStore({ root: join(stateRoot, "trace") }) }),
    audit: createAuditRecorder({ store: createFileAuditStore({ root: join(stateRoot, "audit") }) }),
  };
}

export function createTriageApp(options: TriageHostOptions) {
  const stateRoot = options.stateRoot ?? join(process.env.AAO_PROJECT_ROOT ?? process.cwd(), ".aao", "state");
  const { github, model, identity } = providersFor(options.env ?? process.env, stateRoot, options.fixture);
  const tools = createGitHubIssuesTools({ provider: github });
  const requiredCapabilities = ["model.text_generation", "model.structured_output"] as const;
  const app = createAAO({
    governance: governanceFor(options.participants ?? LOCAL_PARTICIPANTS),
    principalForRun: () => options.principal,
    tools: [tools.getIssue, tools.similarIssues, tools.applyTriage],
    ...persistence(stateRoot, options.backend),
    externalExecution: { enabled: true, tools: [{ ...GITHUB_APPLY_TRIAGE_TOOL_REF }] },
    deterministicExecutors: [...triageExecutors],
    modelAdapters: [model],
    modelBindings: [{ id: "triage.model", priority: 10, capabilities: [...requiredCapabilities], identity, adapterRef: { id: model.manifest.id, version: model.manifest.version } }],
    modelPolicies: [defineModelPolicy({ schemaVersion: 1, id: ASSESS_POLICY_REF, version: "1.0.0", name: "Issue triage draft", requiredCapabilities: [...requiredCapabilities] })],
  });
  return { app };
}

/** Hosted mode (ADR-052): acts as the verified person or key, with this tenant's credentials and database scope only. */
export function createTenantHost({ tenantId, principal, participants, environment, durability }: ProjectHostContext) {
  const { app } = createTriageApp({
    principal, participants, env: { ...environment }, backend: durability,
    // Only the record of which live providers this tenant uses. All Run state is in `durability`.
    stateRoot: join(process.env.AAO_PROJECT_ROOT ?? process.cwd(), ".aao", "state", "tenants", tenantId),
  });
  return { app, registrations, attestedPrincipal: principal, durability };
}
