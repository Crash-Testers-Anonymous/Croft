export function PageSkeleton() {
  return (
    <>
      <div className="topbar">
        <div className="skeleton-block skeleton-title" aria-hidden="true" />
      </div>
      <div className="page" aria-busy="true" aria-live="polite">
        <span className="sr-only">Loading…</span>
        <div className="skeleton-stats">
          <div className="skeleton-block skeleton-stat" />
          <div className="skeleton-block skeleton-stat" />
          <div className="skeleton-block skeleton-stat" />
          <div className="skeleton-block skeleton-stat" />
        </div>
        <div className="skeleton-grid">
          <div className="skeleton-block skeleton-card" />
          <div className="skeleton-block skeleton-card" />
          <div className="skeleton-block skeleton-card" />
        </div>
      </div>
    </>
  );
}
