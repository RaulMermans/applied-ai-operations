import * as framework from "@aao/framework";
import * as conformance from "@aao/framework/conformance";

const expected = [
  "AAOFrameworkError", "AAO_ADAPTER_CONTRACT_VERSION", "AAO_FRAMEWORK_API_VERSION",
  "AdapterContractError", "checkAdapterCompatibility", "createAAO", "createFileDurabilityStore",
  "defineAdapterManifest", "defineAgent", "defineCaseWorkspace", "defineEval", "defineGovernance",
  "defineModelAdapter", "defineModelPolicy", "defineTool", "defineWorkflow",
  "describeOutbox",
].sort();
if (JSON.stringify(Object.keys(framework).sort()) !== JSON.stringify(expected)) {
  throw new Error("Packed Framework root API differs from the supported export snapshot");
}
if (framework.AAO_FRAMEWORK_API_VERSION !== 1 || typeof conformance.verifyAdapterConformance !== "function") {
  throw new Error("Packed Framework API version or conformance export is missing");
}
process.stdout.write("SDK_PUBLIC_API_OK\n");
