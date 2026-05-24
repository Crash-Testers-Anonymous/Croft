'use client';

import { useState, useTransition } from 'react';
import { rotatePublicApiToken } from '@/lib/settings-actions';

export function RotateTokenButton() {
  const [token, setToken] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div>
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={() => startTransition(async () => setToken(await rotatePublicApiToken()))}
      >
        {pending ? 'Generating…' : 'Generate / rotate token'}
      </button>
      {token ? (
        <div className="callout" style={{ marginTop: 10 }}>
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
            <b>Copy this now — it won&apos;t be shown again.</b>
            <div className="mono" style={{ marginTop: 6, wordBreak: 'break-all' }}>
              {token}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
