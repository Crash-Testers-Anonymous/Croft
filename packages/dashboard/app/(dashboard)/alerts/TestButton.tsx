'use client';

import { useState, useTransition } from 'react';

/** Runs a server action that sends a test to an overlay, and says whether anything heard it. */
export function TestButton({
  action,
  label = 'Test',
}: {
  action: () => Promise<{ delivered: number }>;
  label?: string;
}) {
  const [status, setStatus] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span>
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            try {
              const r = await action();
              setStatus(r.delivered > 0 ? 'sent' : 'the overlay is not open anywhere');
            } catch (err) {
              setStatus(err instanceof Error ? err.message : 'failed');
            }
          })
        }
      >
        {pending ? 'Sending…' : label}
      </button>
      {status ? <span className="hint"> {status}</span> : null}
    </span>
  );
}
