'use client';

import { useEffect } from 'react';

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel</div>
          <h1>Something went wrong</h1>
        </div>
      </div>
      <div className="page">
        <div className="callout danger">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          </svg>
          <div>
            <b>This page failed to render.</b>{' '}
            {error.message || 'An unexpected error occurred loading this section.'}
          </div>
        </div>
        <button type="button" className="btn primary" style={{ marginTop: 14 }} onClick={reset}>
          Try again
        </button>
      </div>
    </>
  );
}
