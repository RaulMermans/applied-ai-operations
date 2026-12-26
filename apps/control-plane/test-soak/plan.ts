import type { Hosted, TenantName } from "../test-postgres/hosted.js";

/** What happens to one Run. It follows from the seed and the Run's number, so a printed seed repeats it. */
export const DECISIONS = ["studio", "edit", "remote", "race", "reject", "remote-reject", "edit", "remote"] as const;
/**
 * What the target system does with the first write of a Run:
 * `unavailable` 503. `limited` 429 with Retry-After. `lost` it writes, and the
 * answer is lost. `gone` it writes nothing, and the answer is lost. `crash`
 * the worker is killed while the write is on its way.
 */
export const FAULTS = ["none", "unavailable", "limited", "lost", "gone", "crash", "none"] as const;
export type Decision = (typeof DECISIONS)[number];
export type FaultName = (typeof FAULTS)[number];

/** Mulberry32: a small generator that gives the same numbers for the same seed. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

export interface Target {
  readonly tenant: TenantName;
  /** The account ID or the issue number. No two Runs share one, so every write belongs to one Run. */
  readonly id: string;
  readonly decision: Decision;
  readonly fault: FaultName;
  /** For `crash`: whether the write had arrived when the worker died. */
  readonly arrived: boolean;
  runId?: string;
  approved: boolean;
  writes: number;
  /** A person asked for another attempt since the last write. */
  /** An API key started it. Such a Run has nobody who can ask for another attempt. */
  program: boolean;
  asked: boolean;
}

interface Answer { status: number; retryAfter?: string; apply?: boolean; drop?: boolean; delayMs?: number; crash?: boolean }

export class TargetSystems {
  readonly targets = new Map<string, Target>();
  readonly violations: string[] = [];
  readonly seen: Record<string, number> = {};
  private readonly refused = new Set<Target>();
  private readonly bursts = new Map<TenantName, number>();
  constructor(private readonly onCrash: (target: Target) => void) {}

  key(kind: string, tenant: TenantName, id: string) { return `${kind}/${tenant}/${id}`; }
  /** For this long, the tenant's target system refuses every request of an approved Run with 429 or 503. */
  burst(tenant: TenantName, ms: number) { this.bursts.set(tenant, Date.now() + ms); }

  attach(crm: Hosted, github: Hosted, tenants: readonly TenantName[]) {
    for (const tenant of tenants) {
      crm.crm[tenant].state.plan = (method, id) => {
        const target = this.targets.get(this.key("crm", tenant, id));
        const answer = target && this.answer(target, method === "PUT");
        return answer && { status: answer.status, body: "{}", ...(answer.apply ? { applyFirst: true } : {}), ...(answer.drop ? { hangUp: true } : {}), ...(answer.delayMs ? { delayMs: answer.delayMs } : {}) };
      };
      github.github[tenant].state.plan = (key, issue) => {
        const target = this.targets.get(this.key("github", tenant, String(issue)));
        if (!target) return undefined;
        const comment = key === "POST comments";
        // GitHub has no version check. Only a person may cause a second attempt, unless GitHub said that it did nothing.
        if (comment && target.writes > 0 && !target.asked && !this.refused.has(target)) this.violations.push(`${target.runId}: the comment was sent again without a person`);
        const answer = this.answer(target, comment);
        if (comment) { target.asked = false; if (answer?.status === 429) this.refused.add(target); else this.refused.delete(target); }
        return answer && { status: answer.status, ...(answer.retryAfter ? { headers: { "retry-after": answer.retryAfter } } : {}), ...(answer.apply ? { apply: true } : {}), ...(answer.drop ? { drop: true } : {}), ...(answer.delayMs ? { delayMs: answer.delayMs } : {}) };
      };
    }
  }

  private answer(target: Target, write: boolean): Answer | undefined {
    if (write && !target.approved) this.violations.push(`${target.runId}: a write without an Approval`);
    if (write) target.writes += 1;
    const count = (name: string) => { this.seen[name] = (this.seen[name] ?? 0) + 1; };
    if (target.approved && Date.now() < (this.bursts.get(target.tenant) ?? 0)) {
      count("burst");
      return (this.seen.burst! % 2) === 0 ? { status: 503 } : { status: 429, retryAfter: "1" };
    }
    if (!write || target.writes > 1 || target.fault === "none") return undefined;
    count(target.fault);
    switch (target.fault) {
      case "unavailable": return { status: 503 };
      case "limited": return { status: 429, retryAfter: "1" };
      case "lost": return { status: 200, apply: true, drop: true };
      case "gone": return { status: 503, drop: true };
      case "crash": this.onCrash(target); return { status: 503, delayMs: 5_000, ...(target.arrived ? { apply: true } : {}) };
    }
  }
}
