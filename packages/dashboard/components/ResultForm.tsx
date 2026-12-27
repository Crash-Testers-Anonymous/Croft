'use client';

import type { ReactNode } from 'react';
import { useState, useTransition } from 'react';

export interface FormResult {
  ok: boolean;
  message: string;
  /** Shown once, to copy: a token or an invite link. */
  secret?: string;
}

/** A form whose action answers with a sentence. ActionForm cannot do that: Next strips the text of
 * an error thrown in a server action, and here the text ("the server said ...") is the point. */
export function ResultForm({
  action,
  children,
  className,
}: {
  action: (formData: FormData) => Promise<FormResult>;
  children: ReactNode;
  className?: string;
}) {
  const [result, setResult] = useState<FormResult | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className={className}
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        const formData = new FormData(e.currentTarget);
        setResult(null);
        startTransition(async () => {
          try {
            setResult(await action(formData));
          } catch {
            setResult({ ok: false, message: 'That did not work. Check your role, or try again.' });
          }
        });
      }}
    >
      <fieldset disabled={pending} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
        {children}
      </fieldset>
      {result?.message ? (
        <div
          className={result.ok ? 'hint' : 'callout danger'}
          role="status"
          style={{ marginTop: 8, marginBottom: 0 }}
        >
          <div>
            {result.message}
            {result.secret ? (
              <div className="mono" style={{ marginTop: 6, wordBreak: 'break-all' }}>
                {result.secret}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </form>
  );
}
