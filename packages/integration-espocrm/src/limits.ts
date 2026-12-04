export const ESPOCRM_LIMITS = Object.freeze({
  maxTextChars: 4_000,
  maxNameChars: 256,
  allowedWriteFields: Object.freeze(["type"] as const),
  allowedQualificationTypes: Object.freeze(["Customer", "Partner", "Investor", "Reseller"] as const),
});

export type EspoQualificationType = (typeof ESPOCRM_LIMITS.allowedQualificationTypes)[number];
