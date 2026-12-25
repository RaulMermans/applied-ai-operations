import type { EspoQualificationType } from "./limits.js";

export type EspoCrmFailureReason =
  | "not_found"
  | "precondition_failed"
  | "rejected"
  | "rate_limited"
  | "unavailable"
  | "malformed"
  | "outcome_unknown"
  | "forbidden_dataset";

export type EspoCrmProviderResult<T> =
  | { status: "succeeded"; value: T }
  | { status: "failed"; reason: EspoCrmFailureReason };

export interface EspoAccountRecord {
  id: string;
  name: string;
  type: string;
  industry: string;
  website: string;
  description: string;
  versionNumber: number;
}

export interface EspoQualificationEvidence {
  account: EspoAccountRecord;
  fields: Readonly<Record<string, string>>;
}

export interface EspoQualificationApplyRequest {
  accountId: string;
  expectedVersionNumber: number;
  expectedType: string;
  newType: EspoQualificationType;
  mode: "update" | "abstain";
}

export interface EspoQualificationApplyResult {
  account: EspoAccountRecord;
  mutated: boolean;
  reconciled: boolean;
}

export interface EspoCrmProviderContext {
  readonly signal?: AbortSignal;
}

/**
 * Narrow EspoCRM port. The host supplies credentials and transport.
 * The model never sees this interface.
 */
export interface EspoCrmProvider {
  getAccount(accountId: string, context: EspoCrmProviderContext): Promise<EspoCrmProviderResult<EspoAccountRecord>>;
  getQualificationEvidence(accountId: string, context: EspoCrmProviderContext): Promise<EspoCrmProviderResult<EspoQualificationEvidence>>;
  applyQualification(request: EspoQualificationApplyRequest, context: EspoCrmProviderContext): Promise<EspoCrmProviderResult<EspoQualificationApplyResult>>;
}
