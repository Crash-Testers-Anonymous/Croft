'use client';

import { useState, useTransition } from 'react';
import { rerunAction } from '@/lib/run-actions';

export function RerunButton({ runId }: { runId: number }) {
  const [result, setResult] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <>
      <button
        type="button"
        className="link-btn"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            try {
              setResult(await rerunAction(runId));
            } catch {
              setResult('not allowed, or core is unreachable');
            }
          })
        }
      >
        Run again
      </button>
      {result ? (
        <div className="hint" role="status">
          {result}
        </div>
      ) : null}
    </>
  );
}
