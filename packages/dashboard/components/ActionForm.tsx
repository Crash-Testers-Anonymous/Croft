'use client';

import type { CSSProperties, ReactNode } from 'react';
import { createContext, useContext, useRef, useState, useTransition } from 'react';

const Saves = createContext(0);
/** How often the form around this has been sent with success: a key for a field to be empty again. */
export const useSaves = () => useContext(Saves);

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

// Next's production builds strip the real `message` off any error thrown out of a Server Action
// before it ever reaches the client — the network response literally only carries a numeric
// `digest` (verified directly: a ForbiddenError thrown from requireExactRoles arrives client-side
// as `{"digest":"3063295172"}`, no message field at all — a deliberate security measure, not a
// bug, so server internals never leak to the browser). What lands in `err.message` at that point
// isn't the real error at all — it's React's own generic client-side fallback text for an errored
// RSC segment with no message ("Minified React error #441; visit https://react.dev/errors/441
// ..."), which reads exactly like a rendering crash even though nothing actually crashed. Treat
// "has a digest but the message is React's own redaction placeholder" as "no message" and fall
// back to a description that's honest about what's known (the action failed) without either
// fabricating specifics Next didn't provide or dumping the confusing placeholder text.
function isRedactedProductionError(err: unknown): boolean {
  const withDigest = err as { digest?: unknown; message?: unknown } | null;
  return (
    typeof withDigest?.digest === 'string' &&
    typeof withDigest.message === 'string' &&
    /minified react error/i.test(withDigest.message)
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
  const [saves, setSaves] = useState(0);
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
            setSaves((n) => n + 1);
          } catch (err) {
            if (isFrameworkSignal(err)) throw err;
            if (isRedactedProductionError(err)) {
              setError(
                "Couldn't complete that — you may not have permission to do this, or the request failed. Check your role on the Users page, or try again.",
              );
              return;
            }
            setError(err instanceof Error ? err.message : 'Something went wrong.');
          }
        });
      }}
      aria-busy={pending}
    >
      <Saves.Provider value={saves}>{children}</Saves.Provider>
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
