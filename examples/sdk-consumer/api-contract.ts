import {
  AAOFrameworkError, AAO_ADAPTER_CONTRACT_VERSION, AAO_FRAMEWORK_API_VERSION,
  AdapterContractError, checkAdapterCompatibility, createAAO, defineAdapterManifest,
  defineAgent, defineEval, defineGovernance, defineModelAdapter, defineModelPolicy,
  defineTool, defineWorkflow,
  type AAOApp, type ApprovalRecord, type ModelAdapter, type Principal,
  type ToolDefinition, type WorkflowExecutionResult,
} from "@aao/framework";
import { verifyAdapterConformance, type AdapterConformanceSubject } from "@aao/framework/conformance";

// This file is compiled in the clean consumer. It pins the supported entry
// points and their declaration resolution without running a model provider.
export const publicValues = [
  AAOFrameworkError, AAO_ADAPTER_CONTRACT_VERSION, AAO_FRAMEWORK_API_VERSION,
  AdapterContractError, checkAdapterCompatibility, createAAO, defineAdapterManifest,
  defineAgent, defineEval, defineGovernance, defineModelAdapter, defineModelPolicy,
  defineTool, defineWorkflow, verifyAdapterConformance,
];
export type PublicTypes = [AAOApp, ApprovalRecord, ModelAdapter, Principal, ToolDefinition, WorkflowExecutionResult, AdapterConformanceSubject];
