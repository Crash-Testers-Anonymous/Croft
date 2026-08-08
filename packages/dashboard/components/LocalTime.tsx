'use client';

import { useEffect, useState } from 'react';

/**
 * Renders a date/time formatted in the VIEWER's local timezone, without triggering a hydration
 * mismatch. `new Date(x).toLocaleString()` called directly in a page/component's render body
 * (the pattern this replaces, used to be inlined at ~10 call sites across the dashboard) runs
 * BOTH during SSR (in whatever timezone the server container has — this deployment's containers
 * default to UTC, see M7 in docs/ENGINEERING-REVIEW-2026-08-07.md) and during the client's first
 * render (in the browser's actual local timezone) — same code, two different environments,
 * two different strings, which is exactly React's definition of a hydration mismatch. Caught
 * live: "hiding activity from before 8/6/2026, 9:01:01 AM" (server, UTC) vs "8/6/2026, 4:01:01
 * PM" (client, US Eastern) for the exact same instant, confirmed via Next's dev-mode hydration
 * diff — production only showed a generic "Minified React error #418" with no indication of
 * which text differed or why.
 *
 * Fix: render nothing until mounted (both the server render AND the client's first render before
 * effects run show the SAME thing — an ISO string, which is timezone-independent by definition —
 * so there is nothing to mismatch), then swap to the real locale-formatted string in a
 * `useEffect`, which only ever runs client-side, after hydration has already completed.
 */
export function LocalTime({
  value,
  time = false,
}: {
  value: string | number | Date;
  /** true = time-of-day only (toLocaleTimeString), false (default) = full date+time (toLocaleString). */
  time?: boolean;
}) {
  const iso = new Date(value).toISOString();
  const [formatted, setFormatted] = useState<string | null>(null);

  useEffect(() => {
    const d = new Date(value);
    setFormatted(time ? d.toLocaleTimeString() : d.toLocaleString());
  }, [value, time]);

  return <>{formatted ?? iso}</>;
}
