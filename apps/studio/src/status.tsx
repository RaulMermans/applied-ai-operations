export function StatusBadge({ value }: { value: string }) {
  const normalized = value.toLowerCase();
  const tone =
    ["completed", "approved", "available", "ready", "ok", "confirmed", "matched", "satisfied", "catalog", "declared", "registered"].includes(normalized) ? "ok"
    : normalized.startsWith("queued") || ["waiting", "pending", "reclaiming", "waiting_for_approval", "not_verified", "degraded", "live_execution_verified"].includes(normalized) ? "wait"
    : ["failed", "parked", "rejected", "cancelled", "unavailable", "blocked", "unknown", "effect_unconfirmed", "mismatched", "incompatible", "missing"].includes(normalized) ? "fail"
    : "neutral";
  const label = value.replaceAll("_", " ");
  return <span className={`badge badge-${tone}`} title={value}>{label}</span>;
}
