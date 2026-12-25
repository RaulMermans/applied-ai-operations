import { inspectProject, projectFile } from "@aao/framework/project";
import { compileWorkflowSource } from "@aao/workflow-dsl";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { FRAMEWORK_PIN } from "./pin.js";

export type IntegrationReadiness =
  | "catalog"
  | "declared"
  | "registered"
  | "adapter_conformance_verified"
  | "connectivity_verified"
  | "live_execution_verified"
  | "blocked"
  | "not_verified"
  | "unavailable";

export interface StudioIntegrationDetail {
  readonly id: string;
  readonly identity: string;
  readonly version: string;
  readonly kind: string;
  readonly purpose: string;
  readonly capabilities: readonly string[];
  readonly requirements: readonly { name: string; envNames?: readonly string[]; note: string }[];
  readonly catalog: boolean;
  readonly declaredByProject: boolean;
  readonly hostRegistered: boolean;
  readonly adapterConformanceVerified: boolean;
  readonly connectivityVerified: boolean;
  readonly liveExecutionVerified: boolean;
  readonly status: IntegrationReadiness;
  readonly permissionClasses: readonly string[];
  readonly associatedWorkflows: readonly string[];
  readonly limitations: readonly string[];
  readonly operationalFailures: readonly string[];
  readonly documentation: readonly string[];
  readonly remediation: readonly string[];
  readonly setup: readonly string[];
  readonly probe: { readonly available: false; readonly status: "NOT_VERIFIED"; readonly reason: string };
}

const CATALOG: readonly Omit<StudioIntegrationDetail, "declaredByProject" | "hostRegistered" | "liveExecutionVerified" | "status" | "associatedWorkflows" | "operationalFailures" | "remediation">[] = [
  {
    id: "espocrm",
    identity: "@aao/integration-espocrm",
    version: "1.0.0",
    kind: "crm",
    purpose: "Governed EspoCRM account read and qualification apply Tools. Host injects the provider; Studio never loads the adapter.",
    capabilities: ["espocrm.account.get", "espocrm.account.qualification_evidence", "espocrm.account.apply_qualification"],
    requirements: [
      { name: "Execution mode", envNames: ["AAO_EXECUTION_MODE"], note: "fixture (synthetic) or live. Live never falls back to fixtures." },
      { name: "EspoCRM HTTP", envNames: ["AAO_ESPOCRM_BASE_URL", "AAO_ESPOCRM_API_KEY", "AAO_ESPOCRM_ALLOWED_ACCOUNT_IDS"], note: "Required only for live mode. Names only; values are never read into Studio." },
    ],
    catalog: true,
    adapterConformanceVerified: false,
    connectivityVerified: false,
    permissionClasses: ["read_only", "external_side_effect"],
    limitations: [
      "EspoCRM does not accept a provider idempotency key for Account updates.",
      "A timeout after PUT is an unknown outcome; the runtime must not retry blindly.",
      "No host-owned connectivity probe contract is registered.",
    ],
    documentation: [
      "packages/integration-espocrm",
      "examples/account-qualification/.env.example",
      "docs/architecture/governed-external-execution.md",
    ],
    setup: [
      "Keep AAO_EXECUTION_MODE=fixture until EspoCRM and Ollama are actually available.",
      "For live mode set AAO_EXECUTION_MODE=live plus the EspoCRM URL, API key, and allowed account ids on the trusted host process — not in the browser.",
      "Rebuild examples/account-qualification and start Studio with --project pointing at that directory.",
    ],
    probe: { available: false, status: "NOT_VERIFIED", reason: "This provider has no read-only host-owned probe contract. Studio will not invent a ping." },
  },
  {
    id: "github-issues",
    identity: "@aao/integration-github-issues",
    version: "1.0.0",
    kind: "tool",
    purpose: "Governed GitHub issue read, similar-issue search, and triage apply Tools. Host injects the provider; Studio never loads the adapter.",
    capabilities: ["github.issue.get", "github.issue.similar", "github.issue.apply_triage"],
    requirements: [
      { name: "Execution mode", envNames: ["AAO_EXECUTION_MODE"], note: "fixture (synthetic) or live. Live never falls back to fixtures." },
      { name: "GitHub REST", envNames: ["AAO_GITHUB_TOKEN", "AAO_GITHUB_ALLOWED_REPOSITORIES", "AAO_GITHUB_API_URL"], note: "Required only for live mode. The API URL is optional. Names only; values are never read into Studio." },
    ],
    catalog: true,
    adapterConformanceVerified: false,
    connectivityVerified: false,
    permissionClasses: ["read_only", "external_side_effect"],
    limitations: [
      "GitHub has no idempotency key and no version check for issue comments.",
      "An unclear comment write is confirmed by its marker, or waits for a person. It is never sent again automatically.",
      "No host-owned connectivity probe contract is registered.",
    ],
    documentation: ["packages/integration-github-issues", "examples/issue-triage/README.md", "docs/architecture/governed-external-execution.md"],
    setup: [
      "Keep AAO_EXECUTION_MODE=fixture until a test repository, a token, and a model are available.",
      "For live mode set AAO_EXECUTION_MODE=live plus the token and the allowed repositories on the trusted host process — not in the browser.",
      "Build examples/issue-triage and start Studio with --project pointing at that directory.",
    ],
    probe: { available: false, status: "NOT_VERIFIED", reason: "This provider has no read-only host-owned probe contract. Studio will not invent a ping." },
  },
  {
    id: "ollama",
    identity: "host-owned Ollama model adapter",
    version: "1.0.0",
    kind: "model",
    purpose: "Optional live model of an example project. The scripted adapter is not a live fallback.",
    capabilities: ["model.text_generation", "model.structured_output"],
    requirements: [
      { name: "Live model", envNames: ["AAO_MODEL_PROVIDER", "AAO_OLLAMA_BASE_URL", "AAO_OLLAMA_MODEL"], note: "AAO_MODEL_PROVIDER must be ollama for live mode." },
    ],
    catalog: true,
    adapterConformanceVerified: false,
    connectivityVerified: false,
    permissionClasses: [],
    limitations: ["Studio does not call Ollama. Connectivity is host-owned.", "No generic model marketplace."],
    documentation: ["examples/account-qualification/src/live-model.ts", "examples/issue-triage/src/live-model.ts"],
    setup: [
      "Run a local Ollama instance yourself.",
      "Set AAO_MODEL_PROVIDER=ollama and the model name on the Studio process environment.",
      "Do not paste model keys into Studio.",
    ],
    probe: { available: false, status: "NOT_VERIFIED", reason: "No host-owned Ollama probe is registered with Studio." },
  },
  {
    id: "mcp",
    identity: "aao.mcp-connector@1.0.0",
    version: "1.0.0",
    kind: "tool_provider",
    purpose: "MCP stdio connector. Tools become normal AAO Tools only after the trusted host binds them.",
    capabilities: ["mcp.stdio.session"],
    requirements: [{ name: "Host-owned MCP session", note: "The host imports @aao/mcp-connector. Studio never starts MCP servers." }],
    catalog: true,
    adapterConformanceVerified: false,
    connectivityVerified: false,
    permissionClasses: ["read_only"],
    limitations: ["Studio will not download plugins or execute arbitrary MCP URLs."],
    documentation: ["docs/architecture/mcp-connector.md"],
    setup: ["Register MCP Tools in the trusted host, then restart Studio against that project."],
    probe: { available: false, status: "NOT_VERIFIED", reason: "No MCP connectivity probe is exposed to Studio." },
  },
  {
    id: "public-web",
    identity: "@aao/integration-public-web",
    version: "1.0.0",
    kind: "tool",
    purpose: "Bounded public-web search and page fetch for Company Research.",
    capabilities: ["public_web.search", "public_web.fetch_pages"],
    requirements: [{ name: "Host-injected PublicWebProvider", note: "The host supplies the provider. Environment variables are not registration." }],
    catalog: true,
    adapterConformanceVerified: false,
    connectivityVerified: false,
    permissionClasses: ["read_only"],
    limitations: ["No autonomous browsing.", "No private-system access."],
    documentation: ["docs/proofs/company-research.md"],
    setup: ["Adopt the Company Research pack in a host that registers public_web Tools and a public-web provider."],
    probe: { available: false, status: "NOT_VERIFIED", reason: "No public-web probe contract is registered." },
  },
  {
    id: "documents",
    identity: "@aao/integration-documents",
    version: "1.0.0",
    kind: "tool",
    purpose: "Bounded document text extraction for Document Intelligence.",
    capabilities: ["document.extract_text"],
    requirements: [{ name: "Host-injected DocumentSourceProvider", note: "Opaque document refs; Studio never loads files from the browser." }],
    catalog: true,
    adapterConformanceVerified: false,
    connectivityVerified: false,
    permissionClasses: ["read_only"],
    limitations: ["No OCR.", "No vector index."],
    documentation: ["docs/proofs/document-intelligence.md"],
    setup: ["Adopt the Document Intelligence pack in a host that registers document.extract_text."],
    probe: { available: false, status: "NOT_VERIFIED", reason: "No document-source probe contract is registered." },
  },
];

function compiledToolRefs(projectRoot: string): { tools: Set<string>; workflowsByTool: Map<string, string[]>; models: Set<string> } {
  const tools = new Set<string>();
  const models = new Set<string>();
  const workflowsByTool = new Map<string, string[]>();
  const inspected = inspectProject(projectRoot, FRAMEWORK_PIN);
  for (const item of inspected.workflows) {
    try {
      const file = projectFile(projectRoot, item.source);
      const compiled = compileWorkflowSource(readFileSync(file, "utf8"), extname(file) === ".json" ? "json" : "yaml");
      if (!compiled.ok) continue;
      for (const node of compiled.plan.workflow.nodes) {
        const config = node.config && typeof node.config === "object" ? node.config as Record<string, unknown> : {};
        const toolRef = config.toolRef && typeof config.toolRef === "object" ? config.toolRef as { id?: string } : undefined;
        if (typeof toolRef?.id === "string") {
          tools.add(toolRef.id);
          const list = workflowsByTool.get(toolRef.id) ?? [];
          if (!list.includes(item.id)) list.push(item.id);
          workflowsByTool.set(toolRef.id, list);
        }
        if (typeof config.modelPolicyRef === "string") models.add(config.modelPolicyRef);
      }
    } catch {
      continue;
    }
  }
  return { tools, workflowsByTool, models };
}

function statusOf(row: {
  catalog: boolean;
  declaredByProject: boolean;
  hostRegistered: boolean;
  adapterConformanceVerified: boolean;
  connectivityVerified: boolean;
  liveExecutionVerified: boolean;
  blocked: boolean;
}): IntegrationReadiness {
  if (row.blocked) return "blocked";
  if (row.liveExecutionVerified) return "live_execution_verified";
  if (row.connectivityVerified) return "connectivity_verified";
  if (row.adapterConformanceVerified) return "adapter_conformance_verified";
  if (row.hostRegistered) return "registered";
  if (row.declaredByProject) return "declared";
  if (row.catalog) return "catalog";
  return "unavailable";
}

export function projectIntegrations(projectRoot: string | undefined, hostLoaded: boolean, environment: Readonly<Record<string, string | undefined>> = process.env): StudioIntegrationDetail[] {
  if (!projectRoot) {
    return CATALOG.map((item) => ({
      ...item,
      declaredByProject: false,
      hostRegistered: false,
      liveExecutionVerified: false,
      associatedWorkflows: [],
      operationalFailures: [],
      remediation: ["Demonstration mode has no trusted project host. Start Studio with --project <dir>."],
      status: "catalog" as const,
    }));
  }
  const inspected = inspectProject(projectRoot, FRAMEWORK_PIN, environment);
  const declaredIntegrations = new Set(inspected.manifest?.requirements.integrations ?? []);
  const compiled = compiledToolRefs(projectRoot);
  const diagnostics = inspected.diagnostics.map((item) => `${item.code}: ${item.explanation}`);
  const rows = CATALOG.map((item) => {
    const declared = declaredIntegrations.has(item.id);
    const usedByPlan = item.capabilities.some((cap) => compiled.tools.has(cap) || compiled.models.has(cap));
    const hostRegistered = hostLoaded && usedByPlan;
    const blocked = inspected.status === "BLOCKED" && declared;
    const associated = item.capabilities.flatMap((cap) => compiled.workflowsByTool.get(cap) ?? []);
    const remediation: string[] = [];
    if (!declared && item.permissionClasses.includes("external_side_effect")) remediation.push(`This project does not declare ${item.id}. Add it to aao.project.json requirements.integrations only if the trusted host actually registers the Tools.`);
    if (declared && !hostLoaded) remediation.push("The trusted host did not load. Build host.entry and restart Studio.");
    if (declared && hostLoaded && !usedByPlan) remediation.push("The compiled plan does not reference this integration's Tools. Registration is not inferred from the manifest declaration.");
    if (!item.connectivityVerified) remediation.push("Connectivity stays NOT_VERIFIED until a host-owned probe exists. Environment variables are not operational proof.");
    if (item.id === "espocrm" && environment.AAO_EXECUTION_MODE !== "live") remediation.push("Live EspoCRM verification remains SPRINT_35_LIVE_INTEGRATION_NOT_VERIFIED in this environment.");
    return {
      ...item,
      declaredByProject: declared,
      hostRegistered,
      liveExecutionVerified: false,
      associatedWorkflows: [...new Set(associated)],
      operationalFailures: diagnostics.filter((line) => line.toLowerCase().includes(item.id) || line.includes("INTEGRATION") || line.includes("MODEL")),
      remediation,
      status: statusOf({
        catalog: true,
        declaredByProject: declared,
        hostRegistered,
        adapterConformanceVerified: false,
        connectivityVerified: false,
        liveExecutionVerified: false,
        blocked: Boolean(blocked),
      }),
    };
  });
  for (const extra of declaredIntegrations) {
    if (rows.some((row) => row.id === extra)) continue;
    rows.push({
      id: extra,
      identity: extra,
      version: "unknown",
      kind: "tool",
      purpose: "Declared on the project manifest. No catalog entry.",
      capabilities: [],
      requirements: [],
      catalog: false,
      declaredByProject: true,
      hostRegistered: false,
      adapterConformanceVerified: false,
      connectivityVerified: false,
      liveExecutionVerified: false,
      status: "declared",
      permissionClasses: [],
      associatedWorkflows: [],
      limitations: ["Unknown catalog identity."],
      operationalFailures: diagnostics,
      documentation: [],
      setup: ["Register this integration in the trusted host or remove the unused declaration."],
      remediation: ["Do not treat a manifest declaration as registration or connectivity."],
      probe: { available: false, status: "NOT_VERIFIED", reason: "Unknown providers have no probe contract." },
    });
  }
  return rows;
}

export function summarizeIntegrations(details: readonly StudioIntegrationDetail[]): {
  liveProviderVerification: "NOT_VERIFIED" | "UNAVAILABLE" | "READY";
  integrations: {
    id: string;
    kind: string;
    status: string;
    note: string;
    catalog: boolean;
    declaredByProject: boolean;
    hostRegistered: boolean;
    connectivityVerified: boolean;
  }[];
} {
  return {
    liveProviderVerification: details.some((item) => item.liveExecutionVerified) ? "READY" : "NOT_VERIFIED",
    integrations: details.map((item) => ({
      id: item.id,
      kind: item.kind,
      status: item.status,
      catalog: item.catalog,
      declaredByProject: item.declaredByProject,
      hostRegistered: item.hostRegistered,
      connectivityVerified: item.connectivityVerified,
      note: item.hostRegistered
        ? "Trusted host loaded and the compiled plan references this integration. Connectivity is still NOT_VERIFIED."
        : item.declaredByProject
          ? "Declared on the project manifest. Declaration is not registration or connectivity."
          : item.catalog
            ? "Available in the AAO catalog. Not declared by this project."
            : "Unavailable.",
    })),
  };
}
