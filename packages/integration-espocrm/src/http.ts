import { ESPOCRM_LIMITS, type EspoQualificationType } from "./limits.js";
import { asOptionalString, asVersionNumber, sanitizeCrmText } from "./sanitize.js";
import type {
  EspoAccountRecord,
  EspoCrmFailureReason,
  EspoCrmProvider,
  EspoCrmProviderContext,
  EspoCrmProviderResult,
  EspoQualificationApplyRequest,
  EspoQualificationApplyResult,
  EspoQualificationEvidence,
} from "./provider.js";

export interface EspoCrmHttpProviderOptions {
  baseUrl: string;
  apiKey: string;
  allowedAccountIds: readonly string[];
  /** Upper bound for one HTTP request. A write that exceeds it has an unknown outcome. Default 15 seconds. */
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function parseAccount(value: unknown): EspoAccountRecord | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return undefined;
  const versionNumber = asVersionNumber(record.versionNumber);
  if (versionNumber === undefined) return undefined;
  return {
    id: record.id,
    name: asOptionalString(record.name),
    type: asOptionalString(record.type),
    industry: asOptionalString(record.industry),
    website: asOptionalString(record.website),
    description: sanitizeCrmText(record.description),
    versionNumber,
  };
}

function reasonFromStatus(status: number): EspoCrmFailureReason {
  if (status === 404) return "not_found";
  if (status === 409) return "precondition_failed";
  if (status === 429) return "rate_limited";
  if (status === 408) return "unavailable";
  if (status >= 400 && status < 500) return "rejected";
  return "unavailable";
}

export function createEspoCrmHttpProvider(options: EspoCrmHttpProviderOptions): EspoCrmProvider {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const allowed = new Set(options.allowedAccountIds);
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiKey = options.apiKey;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1) throw new Error("requestTimeoutMs must be a positive integer.");

  const request = async (path: string, init: RequestInit, context: EspoCrmProviderContext): Promise<EspoCrmProviderResult<unknown>> => {
    // Only a write can leave an unknown outcome. A failed read changed nothing.
    const interrupted: EspoCrmFailureReason = init.method === "GET" ? "unavailable" : "outcome_unknown";
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        signal: context.signal ? AbortSignal.any([context.signal, timeout]) : timeout,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "X-Api-Key": apiKey,
          ...(init.headers ?? {}),
        },
      });
    } catch {
      return { status: "failed", reason: interrupted };
    }
    if (!response.ok) return { status: "failed", reason: reasonFromStatus(response.status) };
    try {
      return { status: "succeeded", value: await response.json() };
    } catch {
      return { status: "failed", reason: init.method === "GET" ? "malformed" : "outcome_unknown" };
    }
  };

  const getAccount = async (accountId: string, context: EspoCrmProviderContext): Promise<EspoCrmProviderResult<EspoAccountRecord>> => {
    if (!allowed.has(accountId)) return { status: "failed", reason: "forbidden_dataset" };
    const result = await request(`/api/v1/Account/${encodeURIComponent(accountId)}?select=id,name,type,industry,website,description,versionNumber`, { method: "GET" }, context);
    if (result.status === "failed") return result;
    const account = parseAccount(result.value);
    return account ? { status: "succeeded", value: account } : { status: "failed", reason: "malformed" };
  };

  return {
    getAccount,
    async getQualificationEvidence(accountId, context): Promise<EspoCrmProviderResult<EspoQualificationEvidence>> {
      const account = await getAccount(accountId, context);
      if (account.status === "failed") return account;
      return {
        status: "succeeded",
        value: {
          account: account.value,
          fields: {
            name: account.value.name,
            type: account.value.type,
            industry: account.value.industry,
            website: account.value.website,
            description: account.value.description,
          },
        },
      };
    },
    async applyQualification(input: EspoQualificationApplyRequest, context): Promise<EspoCrmProviderResult<EspoQualificationApplyResult>> {
      if (!allowed.has(input.accountId)) return { status: "failed", reason: "forbidden_dataset" };
      if (!(ESPOCRM_LIMITS.allowedQualificationTypes as readonly string[]).includes(input.newType)) {
        return { status: "failed", reason: "rejected" };
      }
      const before = await getAccount(input.accountId, context);
      if (before.status === "failed") return before;

      if (input.mode === "abstain") {
        if (before.value.type !== input.expectedType) return { status: "failed", reason: "precondition_failed" };
        return { status: "succeeded", value: { account: before.value, mutated: false, reconciled: true } };
      }

      if (before.value.type === input.newType) {
        return { status: "succeeded", value: { account: before.value, mutated: false, reconciled: true } };
      }
      if (before.value.type !== input.expectedType || before.value.versionNumber !== input.expectedVersionNumber) {
        return { status: "failed", reason: "precondition_failed" };
      }

      const put = await request(
        `/api/v1/Account/${encodeURIComponent(input.accountId)}`,
        // EspoCRM checks this header only. A versionNumber in the body is ignored.
        { method: "PUT", headers: { "X-Version-Number": String(input.expectedVersionNumber) }, body: JSON.stringify({ type: input.newType as EspoQualificationType }) },
        context,
      );
      if (put.status === "failed") {
        return put.reason === "unavailable" ? { status: "failed", reason: "outcome_unknown" } : put;
      }
      const after = await getAccount(input.accountId, context);
      if (after.status === "failed") return { status: "failed", reason: "outcome_unknown" };
      if (after.value.type !== input.newType) return { status: "failed", reason: "outcome_unknown" };
      return { status: "succeeded", value: { account: after.value, mutated: true, reconciled: false } };
    },
  };
}
