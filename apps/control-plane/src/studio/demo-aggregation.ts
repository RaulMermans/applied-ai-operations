import type { OperatorInspectionService } from "@aao/operator-inspection";
import { projectIntegrations } from "./hub.js";
import { FRAMEWORK_PIN } from "./pin.js";
import type { StudioAggregation } from "./project-source.js";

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
        ...(query.status ? { status: query.status as "COMPLETED" | "FAILED" | "CANCELLED" | "WAITING" | "RUNNING" | "UNKNOWN" } : {}),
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
