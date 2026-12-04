export function UnavailablePage({ title, sprint }: { title: string; sprint: string }) {
  return (
    <div className="panel">
      <h2>{title}</h2>
      <div className="empty">This view is intentionally unavailable in Sprint 36. It is scheduled for Sprint {sprint} and is not completed functionality.</div>
    </div>
  );
}
