import { createAAO, createFileDurabilityStore, defineGovernance, defineModelPolicy, type Principal } from "@aao/framework";
import { createEspoCrmHttpProvider, createEspoCrmTools } from "@aao/integration-espocrm";
import { join } from "node:path";
import { qualificationExecutors } from "./executors.js";
import { SYNTHETIC_ACCOUNTS, createFixtureCrm, type FixtureCrm } from "./fixture-crm.js";
import { createOllamaQualificationAdapter } from "./live-model.js";
import { ASSESS_POLICY_REF } from "./model-request.js";
import { createScriptedQualificationAdapter } from "./scripted-model.js";

export const ANALYST: Principal = { id: "demo.analyst", type: "user" };
export const MANAGER: Principal = { id: "demo.manager", type: "user" };

export const registrations = [{ id: "account-qualification", version: "1.0.0", source: "workflows/account-qualification.yaml" }];

const governance = defineGovernance({
  actors: [ANALYST, MANAGER],
  roles: [
    { id: "analyst", version: "1.0.0", permissionClasses: ["read_only", "write_draft", "external_side_effect"] },
    { id: "manager", version: "1.0.0", permissionClasses: ["read_only"] },
  ],
  bindings: [
    { id: "analyst.binding", actorId: ANALYST.id, roleId: "analyst", status: "active" },
    { id: "manager.binding", actorId: MANAGER.id, roleId: "manager", status: "active" },
  ],
  policies: [],
});

export interface QualificationHostOptions {
  principal: Principal;
  scenario?: string;
  fixture?: FixtureCrm;
  stateRoot?: string;
}

export function createQualificationApp(options: QualificationHostOptions) {
  const scenario = options.scenario ?? "well_supported";
  const fixture = options.fixture ?? createFixtureCrm(
    SYNTHETIC_ACCOUNTS[scenario] ?? SYNTHETIC_ACCOUNTS.well_supported!,
    process.env.AAO_FIXTURE_CRM_STATE,
  );
  const liveBase = process.env.AAO_ESPOCRM_BASE_URL;
  const liveKey = process.env.AAO_ESPOCRM_API_KEY;
  const allowed = (process.env.AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS ?? "acc001").split(",").map((value) => value.trim()).filter(Boolean);
  const tools = createEspoCrmTools({
    provider: liveBase && liveKey
      ? createEspoCrmHttpProvider({ baseUrl: liveBase, apiKey: liveKey, allowedAccountIds: allowed })
      : fixture.provider,
  });
  const ollamaModel = process.env.AAO_OLLAMA_MODEL;
  const ollamaBase = process.env.AAO_OLLAMA_BASE_URL;
  const liveModel = process.env.AAO_MODEL_PROVIDER === "ollama" && ollamaModel && ollamaBase
    ? createOllamaQualificationAdapter({ baseUrl: ollamaBase, model: ollamaModel })
    : createScriptedQualificationAdapter(scenario);
  const app = createAAO({
    governance,
    principalForRun: () => options.principal,
    tools: [tools.getAccount, tools.getEvidence, tools.applyQualification],
    durability: { store: createFileDurabilityStore({ root: options.stateRoot ?? join(process.cwd(), ".aao", "state") }) },
    externalExecution: { enabled: true, tools: [{ id: "espocrm.account.apply_qualification", version: "1.0.0" }] },
    deterministicExecutors: [...qualificationExecutors],
    modelAdapters: [liveModel],
    modelBindings: [{
      id: "qualification.model",
      priority: 10,
      capabilities: ["model.text_generation", "model.structured_output"],
      identity: {
        provider: process.env.AAO_MODEL_PROVIDER === "ollama" ? "ollama" : "scripted",
        model: ollamaModel ?? "scripted-qualification",
      },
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
  return { app, fixture, tools };
}
