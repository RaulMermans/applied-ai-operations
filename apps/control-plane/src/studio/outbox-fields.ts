import type { ApprovalEditPolicy, GovernedExternalActionProposal, JsonValue } from "@aao/contracts";
import { redactRecord } from "./evidence.js";

/**
 * The fields of a proposal that its Workflow lets a reviewer decide on, as
 * rows for a person. The Workflow's `editPolicy` names them, so Studio and the
 * remote page need no knowledge of any one Workflow.
 */
export interface StudioOutboxField {
  readonly path: string;
  readonly type: "choice" | "string_list" | "text";
  readonly format?: "plain" | "markdown";
  /** The value in the target system when the proposal was made, if the proposal holds it. */
  readonly current?: unknown;
  readonly proposed: unknown;
  /** What may execute. Absent until a human approves. */
  readonly approved?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
/** Redacts by key name, then follows the path. Lists stop the walk, because a field path never enters one. */
function read(payload: unknown, path: string): unknown {
  let current: unknown = redactRecord(payload);
  for (const segment of path.split(".")) {
    if (!isObject(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

/** By convention a proposal keeps the old value of `arguments.x` in `arguments.previous.x`, and that of `arguments.newX` in `arguments.expectedX`. */
function currentValue(payload: unknown, path: string): unknown {
  const segments = path.split(".");
  const leaf = segments.pop()!;
  const parent = segments.map((segment) => `${segment}.`).join("");
  return read(payload, `${parent}previous.${leaf}`) ?? (/^new[A-Z]/.test(leaf) ? read(payload, `${parent}expected${leaf.slice(3)}`) : undefined);
}

export function outboxFields(policy: ApprovalEditPolicy | undefined, proposed: JsonValue | GovernedExternalActionProposal, approved?: unknown): StudioOutboxField[] {
  return (policy?.editable ?? []).flatMap((field): StudioOutboxField[] => {
    const value = read(proposed, field.path);
    if (value === undefined) return [];
    const current = currentValue(proposed, field.path);
    const final = approved === undefined ? undefined : read(approved, field.path);
    return [{
      path: field.path,
      type: "type" in field ? field.type : "choice",
      ...("type" in field && field.type === "text" ? { format: field.format } : {}),
      ...(current === undefined ? {} : { current }),
      proposed: value,
      ...(final === undefined ? {} : { approved: final }),
    }];
  });
}
