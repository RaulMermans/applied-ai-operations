import { defineWorkflow } from "@aao/framework";
import { ASSESS_POLICY_REF } from "./model-request.js";

export const accountQualificationWorkflow = defineWorkflow({
  schemaVersion: 1,
  id: "account-qualification",
  version: "1.2.0",
  name: "CRM account qualification",
  entryNodeId: "intake",
  nodes: [
    { id: "intake", kind: "deterministic", config: { executorRef: { id: "qualification.intake", version: "1.0.0" } } },
    { id: "get_account", kind: "tool", config: { toolRef: { id: "espocrm.account.get", version: "1.0.0" }, inputStateKey: "accountLookup", resultStateKey: "accountResult" } },
    { id: "get_evidence", kind: "tool", config: { toolRef: { id: "espocrm.account.qualification_evidence", version: "1.0.0" }, inputStateKey: "accountLookup", resultStateKey: "evidenceResult" } },
    { id: "build_model_request", kind: "deterministic", config: { executorRef: { id: "qualification.build_model_request", version: "1.0.0" } } },
    { id: "assess", kind: "model", config: { modelPolicyRef: ASSESS_POLICY_REF, requestStateKey: "modelRequest", resultStateKey: "modelResult" } },
    { id: "validate", kind: "deterministic", config: { executorRef: { id: "qualification.validate", version: "1.0.0" } } },
    { id: "approve", kind: "approval", config: { subjectStateKey: "proposal", permissionClasses: ["external_side_effect"], requiredApproverRoleIds: ["manager"], allowSelfApproval: false, editPolicy: { editable: [{ path: "arguments.newType", currentPath: "arguments.expectedType", allowedValues: ["Customer", "Partner", "Investor", "Reseller"], when: { path: "arguments.mode", equals: "update" } }] } } },
    { id: "apply", kind: "tool", config: { toolRef: { id: "espocrm.account.apply_qualification", version: "1.0.0" }, inputStateKey: "proposal", resultStateKey: "applyResult" } },
    { id: "done", kind: "final_output", config: {} },
  ],
  edges: [
    { sourceNodeId: "intake", targetNodeId: "get_account" },
    { sourceNodeId: "get_account", targetNodeId: "get_evidence" },
    { sourceNodeId: "get_evidence", targetNodeId: "build_model_request" },
    { sourceNodeId: "build_model_request", targetNodeId: "assess" },
    { sourceNodeId: "assess", targetNodeId: "validate" },
    { sourceNodeId: "validate", targetNodeId: "approve" },
    { sourceNodeId: "approve", targetNodeId: "apply" },
    { sourceNodeId: "apply", targetNodeId: "done" },
  ],
});

/** The same governed steps. The only difference: approval continues the Run without a person (ADR-049). */
export const autoResumeQualificationWorkflow = defineWorkflow({
  ...accountQualificationWorkflow,
  id: "account-qualification-auto-resume",
  version: "1.1.0",
  name: "CRM account qualification with automatic resume",
  nodes: accountQualificationWorkflow.nodes.map((node) => (node.kind === "approval" ? { ...node, config: { ...(node.config as object), autoResumeOnApproval: true } } : node)),
});
