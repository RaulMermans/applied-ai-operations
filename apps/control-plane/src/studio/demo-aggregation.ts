import type { OperatorInspectionService } from "@aao/operator-inspection";
import { projectIntegrations } from "./hub.js";
import { FRAMEWORK_PIN } from "./pin.js";
import { createHash } from "node:crypto";
import type { StudioOutbox, StudioWorkspace, StudioWorkspaceArtifact } from "./case-workspace.js";
import type { StudioAggregation } from "./project-source.js";

/** The one demonstration Run that shows a sample Case Workspace. */
const SAMPLE_RUN = "run.northstar.cr.001";
const sampleArtifact = (name: string, contentType: string, content: string): StudioWorkspaceArtifact => ({
  name, contentType, content, byteSize: Buffer.byteLength(content), sha256: createHash("sha256").update(content).digest("hex"),
  producer: { nodeId: "demonstration.sample", step: 0, attempt: 1, revision: 0, recordedAt: "2026-01-01T00:00:00.000Z" },
});
const sampleProposal = (newType: string) => ({ operation: "crm.account.apply_qualification", target: { system: "demo.crm", resourceType: "account", resourceId: "demo-001" }, arguments: { accountId: "demo-001", expectedType: "Customer", newType } });
const SAMPLE_WORKSPACE: StudioWorkspace = {
  artifacts: [
    sampleArtifact("brief.md", "text/markdown", "# Case brief: Demonstration account\n\nSample content. No agent produced this file and no system was contacted.\n\n- Current type: Customer\n"),
    sampleArtifact("findings.json", "application/json", JSON.stringify({ decision: "update", proposedType: "Partner", rationale: "Sample rationale.", basedOn: ["brief.md"] }, null, 2)),
    sampleArtifact("proposed-crm-update.json", "application/json", JSON.stringify(sampleProposal("Partner"), null, 2)),
  ],
  withheld: [],
};
const SAMPLE_OUTBOX: StudioOutbox = {
  approvalId: "demonstration.sample", status: "approved", proposed: sampleProposal("Partner"), approved: sampleProposal("Reseller"),
  changes: [{ path: "arguments.newType", proposed: "Partner", approved: "Reseller" }], editable: [],
  fields: [{ path: "arguments.newType", type: "choice", current: "Customer", proposed: "Partner", approved: "Reseller" }],
  reason: "Sample correction.", decidedBy: "demo.reviewer", decidedAt: "2026-01-01T00:05:00.000Z", evidence: "unavailable", autoResume: false, retries: [],
};

/** Studio over demonstration fixtures. Read-only: it executes nothing and exposes no Approval subject. */
export function createDemoStudioAggregation(inspection: OperatorInspectionService): StudioAggregation {
  return {
    async project() {
      const overview = await inspection.getOverview();
      return {
        readOnly: true,
        dataClass: "demonstration",
        evidenceKind: "demonstration_fixture",
        name: "AAO demonstration",
        projectId: "aao.demo",
        frameworkVersion: FRAMEWORK_PIN,
        readiness: "NOT_VERIFIED",
        durabilityRoot: null,
        durabilityBackend: "none",
        registeredWorkflows: overview.workflows.map((item) => ({
          id: item.workflowId,
          version: item.version,
          source: "canonical-fixture",
          status: "NOT_VERIFIED",
          planFingerprint: item.planFingerprint,
        })),
        inspectionSources: overview.sources,
        provenance: overview.provenance,
        liveProviderVerification: "NOT_VERIFIED",
        operations: { enabled: false, reason: "Demonstration mode does not execute Workflows or resolve Approvals." },
      };
    },
    async overview() {
      const overview = await inspection.getOverview();
      const project = await this.project();
      const known = overview.counts.knownRuns;
      return {
        project,
        metrics: [
          { id: "knownRuns", label: "Known Runs", value: known, scope: "Demonstration fixture collection" },
          { id: "completedRuns", label: "Completed", value: overview.recentRuns.filter((item) => item.status === "COMPLETED").length, scope: "Bounded recent demonstration Runs" },
          { id: "failedRuns", label: "Failed", value: overview.recentRuns.filter((item) => item.status === "FAILED").length, scope: "Bounded recent demonstration Runs" },
          { id: "pendingApprovals", label: "Pending Approvals", value: overview.approvals.filter((item) => item.status === "pending").length, scope: "Demonstration Approval records" },
          { id: "unresolvedExternal", label: "Unresolved external actions", value: null, scope: "Not present on demonstration fixtures", unavailableReason: "Demonstration fixtures do not journal governed external actions" },
        ],
        recentRuns: overview.recentRuns,
        pendingApprovals: overview.approvals.filter((item) => item.status === "pending"),
        unresolvedExternalActions: [],
        ...(known === 0 ? { emptyGuidance: "This demonstration source has no Runs." } : {}),
      };
    },
    workflows: () => inspection.listWorkflows(),
    workflow: async (id: string) => (await inspection.listWorkflows()).find((item) => item.workflowId === id),
    runs: async (query) => {
      let items = await inspection.listKnownRuns({
        ...(query.status ? { status: query.status as "COMPLETED" | "FAILED" | "CANCELLED" | "WAITING_FOR_APPROVAL" | "RUNNING" | "UNKNOWN" } : {}),
        limit: 100,
      });
      if (query.search) items = items.filter((item) => item.runId.toLowerCase().includes(query.search!.toLowerCase()));
      if (query.workflowId) items = items.filter((item) => item.workflowId === query.workflowId);
      return items;
    },
    run: async (id) => {
      try {
        const view = await inspection.getRunInspection(id);
        const advanced = await inspection.getAdvancedRunInspection(id).catch(() => undefined);
        const workflow = (await inspection.listWorkflows()).find((item) => item.workflowId === view.summary.workflowId);
        return {
          summary: view.summary,
          inspection: view,
          evidenceKind: "demonstration_fixture",
          ...(id === SAMPLE_RUN ? { workspace: SAMPLE_WORKSPACE, outbox: [SAMPLE_OUTBOX] } : {}),
          ...(advanced ? { advanced } : {}),
          ...(workflow ? { workflow } : {}),
        };
      } catch {
        return undefined;
      }
    },
    approvals: async () =>
      (await inspection.listKnownApprovals()).map((item) => ({
        ...item,
        proposalSummary: "Demonstration proposal — subject not exposed in Studio",
      })),
    approval: async (id: string) => {
      const row = (await inspection.listKnownApprovals()).map((item) => ({
        ...item,
        proposalSummary: "Demonstration proposal — subject not exposed in Studio",
      })).find((item) => item.approvalId === id);
      if (!row) return undefined;
      return {
        ...row,
        subjectAvailable: false,
        resolutionEnabled: false,
        resolutionBlockReason: "Demonstration fixtures do not expose Approval subjects for resolution.",
      };
    },
    audit: async () => [],
    integrations: async () => projectIntegrations(undefined, false).map((item) => ({
      id: item.id,
      kind: item.kind === "crm" || item.kind === "model" || item.kind === "tool" ? item.kind : "tool",
      configured: false,
      registrationVerified: false,
      connectivityVerified: false,
      status: "not_verified",
      note: "Demonstration catalog. Not a trusted project registration.",
    })),
  };
}
