'use client';

import type { CSSProperties, ReactNode } from 'react';
import { useRef, useState, useTransition } from 'react';

// Next.js encodes control-flow signals (redirect(), notFound(), etc.) as thrown
// errors carrying a `digest` starting with a known prefix. Those must propagate
// unchanged so the framework can act on them — only genuine failures should be
// caught and shown inline.
function isFrameworkSignal(err: unknown): boolean {
  const digest = (err as { digest?: unknown } | null)?.digest;
  return (
    typeof digest === 'string' &&
    (digest.startsWith('NEXT_REDIRECT') ||
      digest.startsWith('NEXT_NOT_FOUND') ||
      digest.startsWith('NEXT_HTTP_ERROR_FALLBACK'))
  );
}

/**
 * Drop-in replacement for `<form action={serverAction}>` that keeps a thrown
 * server-action error inline (next to the form) instead of letting it bubble
 * up to the nearest error.tsx boundary. Mirrors the try/catch + useTransition
 * pattern already used by TestFireButton / TestFireOverlay / RotateTokenButton.
 */
export function ActionForm({
  action,
  children,
  className,
  style,
}: {
  action: (formData: FormData) => Promise<unknown>;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={formRef}
      className={className}
      style={style}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        const formData = new FormData(e.currentTarget);
        startTransition(async () => {
          try {
            await action(formData);
          } catch (err) {
            if (isFrameworkSignal(err)) throw err;
            setError(err instanceof Error ? err.message : 'Something went wrong.');
          }
        });
      }}
      aria-busy={pending}
    >
      {children}
      {error ? (
        <div className="callout danger" role="alert" style={{ marginTop: 12 }}>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          </svg>
          <div>{error}</div>
        </div>
      ) : null}
    </form>
  );
}
