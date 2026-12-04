import { createHash } from "node:crypto";
import { canonicalJsonStringify, type JsonValue } from "@aao/contracts";
import { DURABILITY_FAILURE_CODES, type DurabilityFailure, type DurableRunResult } from "@aao/durability";
import { RUNTIME_FAILURE_CODES, type WorkflowExecutionResult } from "@aao/runtime";

/** Deterministic fingerprint of trusted host registrations bound to a durable Run at start. */
export function fingerprintHostBindings(material: JsonValue): string {
  return createHash("sha256").update(canonicalJsonStringify({ domain: "aao.host-bindings.v1", material }), "utf8").digest("hex");
}

const durabilityCodes = new Set<string>(DURABILITY_FAILURE_CODES);
const runtimeCodes = new Set<string>(RUNTIME_FAILURE_CODES);

/** Maps a durability-host result onto the Framework's canonical Runtime result shape. */
export function asWorkflowResult(result: DurableRunResult): WorkflowExecutionResult {
  if (result.ok) return result;
  if (runtimeCodes.has(result.failure.code) && !durabilityCodes.has(result.failure.code)) return result as WorkflowExecutionResult;
  if (durabilityCodes.has(result.failure.code)) {
    const failure = result.failure as DurabilityFailure;
    return {
      ok: false,
      failure: {
        code: "DURABILITY_PERSISTENCE_FAILED",
        message: failure.message,
        details: { durabilityCode: failure.code, ...(failure.operationId ? { operationId: failure.operationId } : {}) },
      },
      ...(result.execution ? { execution: result.execution } : {}),
    };
  }
  return result as WorkflowExecutionResult;
}
