import { createHash } from "node:crypto";
import { canonicalJsonStringify, type JsonValue } from "@aao/contracts";
import type { CompiledWorkflowPlan } from "@aao/workflow-dsl";

/** One fingerprint implementation shared by Framework execution and static project discovery. */
export function fingerprintCompiledPlan(plan: CompiledWorkflowPlan): string {
  return createHash("sha256").update(canonicalJsonStringify(plan as unknown as JsonValue), "utf8").digest("hex");
}
