import {
  CANONICAL_CAPABILITY_PACKS,
  createCapabilityPackCatalog,
  getRequiredProofName,
  type CapabilityPack,
} from "@aao/capability-packs";
import {
  projectCapabilityPackSummary,
  projectPackCompatibilitySummary,
  type CapabilityPackSummary,
  type IntegrationRequirementDiagnostic,
  type PackCompatibilitySummary,
} from "@aao/operator-inspection";

const catalog = createCapabilityPackCatalog(CANONICAL_CAPABILITY_PACKS);

export interface StudioPackDetail {
  readonly summary: CapabilityPackSummary;
  readonly businessPurpose: string;
  readonly limitations: readonly string[];
  readonly adoption: readonly string[];
  readonly compatibility: {
    readonly status: "READY" | "BLOCKED" | "NOT_VERIFIED" | "UNAVAILABLE";
    readonly verified: boolean;
    readonly diagnostic: string;
    readonly requirements: readonly IntegrationRequirementDiagnostic[];
  };
}

function packStatus(compat: PackCompatibilitySummary | undefined): StudioPackDetail["compatibility"]["status"] {
  if (!compat) return "NOT_VERIFIED";
  if (compat.status === "COMPATIBLE" && compat.verified) return "READY";
  if (compat.status === "INCOMPATIBLE") return "BLOCKED";
  if (compat.status === "UNAVAILABLE") return "UNAVAILABLE";
  return "NOT_VERIFIED";
}

function requirement(
  category: IntegrationRequirementDiagnostic["category"],
  name: string,
  requiredRef: string,
): IntegrationRequirementDiagnostic {
  return {
    category,
    name,
    requiredRef,
    status: "NOT_VERIFIED",
    reasonCode: "PACK_EVIDENCE_UNAVAILABLE",
    diagnostic: "Trusted registration evidence is unavailable. Pack manifest requirements are not proof.",
    remediation: "Register the exact requirement on the trusted host with a ProofRegistrationSnapshot. Studio will not fabricate that snapshot.",
  };
}

function checklist(pack: CapabilityPack): IntegrationRequirementDiagnostic[] {
  const m = pack.manifest;
  const rows: IntegrationRequirementDiagnostic[] = [
    requirement("workflow", `Workflow ${m.workflow.id}@${m.workflow.version}`, m.workflow.planFingerprint),
    ...m.requirements.toolRefs.map((tool) => requirement("tool", `Tool ${tool.id}@${tool.version}`, `${tool.id}@${tool.version}`)),
    ...m.requirements.modelPolicyRefs.map((id) => requirement("model_policy", `Model policy ${id}`, id)),
    ...m.requirements.modelCapabilities.map((id) => requirement("model_capability", `Model capability ${id}`, id)),
    ...m.requirements.integrationSlots.map((slot) => requirement("integration", `Integration slot ${slot.slot}`, slot.slot)),
    ...m.requirements.preliminaryPermissions.map((id) => requirement("governance", `Permission ${id}`, id)),
  ];
  if (m.requirements.approval?.required) {
    rows.push(requirement("approval", `Approval roles ${m.requirements.approval.requiredRoleIds.join(", ")}`, m.requirements.approval.requiredRoleIds.join(",")));
  }
  rows.push(requirement("evaluation", `Eval profile ${m.verification.evalProfileRef}`, m.verification.evalProfileRef));
  return rows;
}

function adoptionCopy(pack: CapabilityPack, status: StudioPackDetail["compatibility"]["status"]): string[] {
  const proof = getRequiredProofName(pack.manifest.id);
  if (status === "READY") {
    return [`Trusted registration evidence satisfies ${pack.identity}. Keep activation on the trusted host; Studio does not grant Tool permissions.`];
  }
  return [
    `A pack is READY only when a trusted ProofRegistrationSnapshot satisfies every requirement. This listing is not activation.`,
    `Enable proof '${proof}' on a CompanyManifest, register the pinned workflow, Tools, model policies, and eval profile on the host, then restart Studio against that project.`,
    `Reuse examples/capability-packs. Do not add side-effect Tools to this pack without a separate architecture decision.`,
  ];
}

export function listStudioPacks(query?: string): CapabilityPack[] {
  return [...(query ? catalog.searchCapabilityPacks(query) : catalog.listCapabilityPacks())];
}

export function describeStudioPack(
  identity: string,
  options?: {
    companyManifest?: unknown;
    registrationEvidence?: Parameters<typeof projectPackCompatibilitySummary>[0]["registrationEvidence"];
  },
): StudioPackDetail | undefined {
  const pack = catalog.getCapabilityPack(identity.includes("@") ? identity : `${identity}@1.0.0`)
    ?? CANONICAL_CAPABILITY_PACKS.find((item) => item.manifest.id === identity || item.identity === identity);
  if (!pack) return undefined;
  const summary = projectCapabilityPackSummary(pack);
  let compatibility: PackCompatibilitySummary | undefined;
  if (options?.companyManifest) {
    compatibility = projectPackCompatibilitySummary({
      companyManifest: options.companyManifest,
      pack,
      ...(options.registrationEvidence ? { registrationEvidence: options.registrationEvidence } : {}),
    });
  }
  const status = packStatus(compatibility);
  return {
    summary,
    businessPurpose: pack.manifest.documentation.summary,
    limitations: pack.manifest.documentation.limitations,
    adoption: adoptionCopy(pack, status),
    compatibility: {
      status,
      verified: compatibility?.verified === true,
      diagnostic: compatibility?.diagnostic
        ?? "This project has no CompanyManifest or ProofRegistrationSnapshot. Compatibility cannot be assumed from the pack catalog.",
      requirements: checklist(pack).map((row) => {
        if (status === "READY") return { ...row, status: "SATISFIED", diagnostic: "Satisfied by trusted registration evidence.", reasonCode: undefined, remediation: undefined };
        return row;
      }),
    },
  };
}

export function studioPackRows(query?: string) {
  return listStudioPacks(query).map((pack) => {
    const detail = describeStudioPack(pack.identity)!;
    return {
      id: pack.manifest.id,
      identity: pack.identity,
      name: pack.manifest.name,
      version: pack.manifest.version,
      category: pack.manifest.category,
      description: pack.manifest.description,
      outcomeClass: pack.manifest.execution.outcomeClass,
      compatibility: detail.compatibility.status,
      verified: detail.compatibility.verified,
    };
  });
}
