import type { PermissionClass, ToolSpec } from "@aao/contracts";

/**
 * The permission classes Tool Runtime V1 is able to execute safely. This is
 * an execution *support gate*, not authorization: it says which kinds of
 * Tool this runtime version may run at all, and says nothing about whether a
 * given actor, Agent, or workflow is permitted to invoke a given Tool. Actor
 * / policy / approval enforcement is the next governance sprint's job.
 *
 * Baseline execution is `read_only` and `write_draft`. `external_side_effect`
 * is not listed here: it is admitted only through the host gate in
 * `executeTool`, never by extending this array. `destructive` and
 * `sensitive_data` remain refused (see docs/security/permission-model.md).
 */
export const SUPPORTED_TOOL_PERMISSION_CLASSES: readonly PermissionClass[] = ["read_only", "write_draft"];

/**
 * Every permission class a Tool requires must be supported — not just the
 * first. `["read_only", "sensitive_data"]` is therefore unsupported.
 * Registering a Tool does not bypass this: registration means trusted code
 * exists, never that V1 may execute it.
 */
export function checkToolPermissionSupport(spec: Pick<ToolSpec, "permissionClasses">): { supported: true } | { supported: false; unsupported: PermissionClass[] } {
  const unsupported = spec.permissionClasses.filter((permissionClass) => !SUPPORTED_TOOL_PERMISSION_CLASSES.includes(permissionClass));
  return unsupported.length === 0 ? { supported: true } : { supported: false, unsupported };
}
