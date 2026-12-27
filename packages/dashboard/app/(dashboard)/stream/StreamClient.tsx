'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

/** Reloads the page's data while platforms are still answering. */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}

/** A date-and-time field in the browser's time zone, submitted as an ISO date. */
export function StartTimeField() {
  const [iso, setIso] = useState('');
  return (
    <div className="field">
      <label htmlFor="startLocal">Start a new broadcast at (blank: now)</label>
      <input
        id="startLocal"
        type="datetime-local"
        onChange={(e) => setIso(e.target.value ? new Date(e.target.value).toISOString() : '')}
      />
      <input type="hidden" name="startAt" value={iso} />
    </div>
  );
}
