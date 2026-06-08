'use client';

import { useEffect } from 'react';

export default function GlobalError({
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
    <div className="login-shell">
      <div className="login-card">
        <div className="login-brand">
          <div className="brand-mark">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
              <path d="M4 12L10 6V10H20V14H10V18L4 12Z" fill="#1c0d05" />
            </svg>
          </div>
          <div className="brand-name">
            streamtool <span>/ panel</span>
          </div>
        </div>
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
            <b>Something went wrong.</b> {error.message || 'An unexpected error occurred.'}
          </div>
        </div>
        <button
          type="button"
          className="btn primary"
          style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
          onClick={reset}
        >
          Try again
        </button>
      </div>
    </div>
  );
}
