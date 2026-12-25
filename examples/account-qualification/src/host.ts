import { createAAO, createFileDurabilityStore, defineGovernance, defineModelPolicy, type DurableBackend, type Principal } from "@aao/framework";
import type { ProjectHostContext, ProjectParticipant } from "@aao/framework/project";
import { createEspoCrmHttpProvider, createEspoCrmTools } from "@aao/integration-espocrm";
import { createAuditRecorder, createFileAuditStore, createFileTraceStore, createTraceRecorder } from "@aao/observability";
import { join } from "node:path";
import { qualificationExecutors } from "./executors.js";
import {
  persistLiveProviderIdentity,
  resolveLiveProviders,
  resolveQualificationExecutionMode,
} from "./execution-mode.js";
import { SYNTHETIC_ACCOUNTS, createFixtureCrm, type FixtureCrm } from "./fixture-crm.js";
import { createOllamaQualificationAdapter } from "./live-model.js";
import { ASSESS_POLICY_REF } from "./model-request.js";
import { createScriptedQualificationAdapter } from "./scripted-model.js";

export const ANALYST: Principal = { id: "demo.analyst", type: "user" };
export const MANAGER: Principal = { id: "demo.manager", type: "user" };

export const registrations = [
  { id: "account-qualification", version: "1.1.0", source: "workflows/account-qualification.yaml" },
  { id: "account-qualification-auto-resume", version: "1.0.0", source: "workflows/account-qualification-auto-resume.yaml" },
];

const ROLES = [
  { id: "analyst", version: "1.0.0", permissionClasses: ["read_only", "write_draft", "external_side_effect"] },
  { id: "manager", version: "1.0.0", permissionClasses: ["read_only"] },
] as const;
const ROLE_OF = { requester: "analyst", reviewer: "manager" } as const;

/** AAO says who takes part and in which role. What a role may do is decided here. */
const governanceFor = (participants: readonly ProjectParticipant[]) => defineGovernance({
  actors: participants.map((item) => item.principal),
  roles: ROLES.map((role) => ({ ...role, permissionClasses: [...role.permissionClasses] })),
  bindings: participants.flatMap(({ principal, roles }) => roles.map((role) => ({ id: `${principal.id}.${ROLE_OF[role]}`, actorId: principal.id, roleId: ROLE_OF[role], status: "active" }))),
  policies: [],
});
const LOCAL_PARTICIPANTS: readonly ProjectParticipant[] = [{ principal: ANALYST, roles: ["requester"] }, { principal: MANAGER, roles: ["reviewer"] }];

export interface QualificationHostOptions {
  principal: Principal;
  scenario?: string;
  fixture?: FixtureCrm;
  stateRoot?: string;
  env?: NodeJS.ProcessEnv;
  /** A shared backend replaces the local files for Run state, Approvals, Trace, and Audit. */
  backend?: DurableBackend;
  /** Who takes part. Without it, the two local demonstration identities. */
  participants?: readonly ProjectParticipant[];
}

function persistence(stateRoot: string, backend: DurableBackend | undefined) {
  if (backend) return { durability: { store: backend.store }, trace: backend.trace, audit: backend.audit };
  return {
    durability: { store: createFileDurabilityStore({ root: stateRoot }) },
    trace: createTraceRecorder({ store: createFileTraceStore({ root: join(stateRoot, "trace") }) }),
    audit: createAuditRecorder({ store: createFileAuditStore({ root: join(stateRoot, "audit") }) }),
  };
}

export function createQualificationApp(options: QualificationHostOptions) {
  const env = options.env ?? process.env;
  const governance = governanceFor(options.participants ?? LOCAL_PARTICIPANTS);
  const scenario = options.scenario ?? "well_supported";
  const stateRoot = options.stateRoot ?? join(process.env.AAO_PROJECT_ROOT ?? process.cwd(), ".aao", "state");
  const mode = resolveQualificationExecutionMode(env);
  const fixture = options.fixture ?? createFixtureCrm(
    SYNTHETIC_ACCOUNTS[scenario] ?? SYNTHETIC_ACCOUNTS.well_supported!,
    mode === "fixture" ? env.AAO_FIXTURE_CRM_STATE : undefined,
    { ambiguousApply: scenario === "ambiguous_apply" },
  );

  if (mode === "live") {
    const live = resolveLiveProviders(env);
    persistLiveProviderIdentity(stateRoot, live.identity);
    const tools = createEspoCrmTools({
      provider: createEspoCrmHttpProvider({
        baseUrl: live.identity.crm.baseUrl,
        apiKey: live.apiKey,
        allowedAccountIds: [...live.identity.allowedAccountIds],
      }),
    });
    const liveModel = createOllamaQualificationAdapter({
      baseUrl: live.identity.model.baseUrl,
      model: live.identity.model.model,
    });
    const app = createAAO({
      governance,
      principalForRun: () => options.principal,
      tools: [tools.getAccount, tools.getEvidence, tools.applyQualification],
      ...persistence(stateRoot, options.backend),
      externalExecution: { enabled: true, tools: [{ id: "espocrm.account.apply_qualification", version: "1.0.0" }] },
      deterministicExecutors: [...qualificationExecutors],
      modelAdapters: [liveModel],
      modelBindings: [{
        id: "qualification.model",
        priority: 10,
        capabilities: ["model.text_generation", "model.structured_output"],
        identity: { provider: "ollama", model: live.identity.model.model },
        adapterRef: { id: liveModel.manifest.id, version: liveModel.manifest.version },
      }],
      modelPolicies: [defineModelPolicy({
        schemaVersion: 1,
        id: ASSESS_POLICY_REF,
        version: "1.0.0",
        name: "Account qualification assessment",
        requiredCapabilities: ["model.text_generation", "model.structured_output"],
      })],
    });
    return { app, fixture, tools, executionMode: mode, providerIdentity: live.identity };
  }

  const tools = createEspoCrmTools({ provider: fixture.provider });
  const scripted = createScriptedQualificationAdapter(scenario);
  const app = createAAO({
    governance,
    principalForRun: () => options.principal,
    tools: [tools.getAccount, tools.getEvidence, tools.applyQualification],
    ...persistence(stateRoot, options.backend),
    externalExecution: { enabled: true, tools: [{ id: "espocrm.account.apply_qualification", version: "1.0.0" }] },
    deterministicExecutors: [...qualificationExecutors],
    modelAdapters: [scripted],
    modelBindings: [{
      id: "qualification.model",
      priority: 10,
      capabilities: ["model.text_generation", "model.structured_output"],
      identity: { provider: "scripted", model: "scripted-qualification" },
      adapterRef: { id: scripted.manifest.id, version: scripted.manifest.version },
    }],
    modelPolicies: [defineModelPolicy({
      schemaVersion: 1,
      id: ASSESS_POLICY_REF,
      version: "1.0.0",
      name: "Account qualification assessment",
      requiredCapabilities: ["model.text_generation", "model.structured_output"],
    })],
  });
  return { app, fixture, tools, executionMode: mode, providerIdentity: undefined };
}

/** Hosted mode (ADR-052): acts as the verified person or key, with this tenant's credentials and database scope only. */
export function createTenantHost({ tenantId, principal, participants, environment, durability }: ProjectHostContext) {
  const { app } = createQualificationApp({
    principal, participants, env: { ...environment }, backend: durability,
    // Only the record of which live providers this tenant uses. All Run state is in `durability`.
    stateRoot: join(process.env.AAO_PROJECT_ROOT ?? process.cwd(), ".aao", "state", "tenants", tenantId),
  });
  return { app, registrations, attestedPrincipal: principal, durability };
}
