'use client';

import { useState, useTransition } from 'react';
import { testFireOverlay } from '@/lib/overlays-actions';

export function TestFireOverlay({ name }: { name: string }) {
  const [status, setStatus] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      className="link-btn"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          try {
            const r = await testFireOverlay(name);
            setStatus(r.delivered > 0 ? 'sent' : 'no viewers connected');
          } catch (err) {
            setStatus(err instanceof Error ? err.message : 'failed');
          }
        })
      }
    >
      {pending ? 'Firing…' : (status ?? 'Test-fire')}
    </button>
  );
}
