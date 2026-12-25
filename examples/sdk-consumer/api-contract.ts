import {
  AAOFrameworkError, AAO_ADAPTER_CONTRACT_VERSION, AAO_FRAMEWORK_API_VERSION,
  AdapterContractError, checkAdapterCompatibility, createAAO, defineAdapterManifest,
  defineAgent, defineCaseWorkspace, defineEval, defineGovernance, defineModelAdapter, defineModelPolicy,
  defineTool, defineWorkflow, describeOutbox,
  type AAOApp, type ApprovalRecord, type CaseWorkspaceDefinition, type ModelAdapter, type OutboxField, type OutboxItem, type Principal,
  type ToolDefinition, type WorkflowExecutionResult,
} from "@aao/framework";
import { verifyAdapterConformance, type AdapterConformanceSubject } from "@aao/framework/conformance";

// This file is compiled in the clean consumer. It pins the supported entry
// points and their declaration resolution without running a model provider.
export const publicValues = [
  AAOFrameworkError, AAO_ADAPTER_CONTRACT_VERSION, AAO_FRAMEWORK_API_VERSION,
  AdapterContractError, checkAdapterCompatibility, createAAO, defineAdapterManifest,
  defineAgent, defineCaseWorkspace, defineEval, defineGovernance, defineModelAdapter, defineModelPolicy,
  defineTool, defineWorkflow, describeOutbox, verifyAdapterConformance,
];
export type PublicTypes = [AAOApp, ApprovalRecord, CaseWorkspaceDefinition, OutboxField, OutboxItem, ModelAdapter, Principal, ToolDefinition, WorkflowExecutionResult, AdapterConformanceSubject];
