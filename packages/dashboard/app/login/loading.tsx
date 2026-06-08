export default function LoginLoading() {
  return (
    <div className="login-shell">
      <div className="login-card" aria-busy="true" aria-live="polite">
        <span className="sr-only">Loading…</span>
        <div className="login-brand">
          <div className="skeleton-block" style={{ width: 26, height: 26, borderRadius: 7 }} />
          <div className="skeleton-block skeleton-title" style={{ marginBottom: 0 }} />
        </div>
        <div className="skeleton-block" style={{ height: 38, marginBottom: 14 }} />
        <div className="skeleton-block" style={{ height: 38, marginBottom: 14 }} />
        <div className="skeleton-block" style={{ height: 38 }} />
      </div>
    </div>
  );
}
