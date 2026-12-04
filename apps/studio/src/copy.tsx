export function CopyId({ value, label }: { value: string; label?: string }) {
  return (
    <span className="copy-id">
      <code className="mono truncate" title={value}>{value}</code>
      <button
        className="btn btn-quiet"
        type="button"
        onClick={() => { void navigator.clipboard?.writeText(value); }}
        aria-label={`Copy ${label ?? "identifier"}`}
      >
        Copy
      </button>
    </span>
  );
}
