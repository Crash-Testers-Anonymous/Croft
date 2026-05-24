'use client';

import { useState, useTransition } from 'react';
import { testFireAction } from '@/lib/actions-core';

export function TestFireButton({ id }: { id: number }) {
  const [result, setResult] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            try {
              const r = await testFireAction(id);
              setResult(r.ok ? 'fired ok' : `error: ${r.error}`);
            } catch (err) {
              setResult(err instanceof Error ? err.message : 'test-fire failed');
            }
          })
        }
      >
        {pending ? 'Firing…' : 'Test-fire'}
      </button>
      {result ? (
        <span className="mono" style={{ fontSize: 12, color: 'var(--text-dim)' }}>
          {result}
        </span>
      ) : null}
    </div>
  );
}
