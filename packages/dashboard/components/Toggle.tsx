'use client';

import { useState, useTransition } from 'react';

export function Toggle({
  id,
  defaultOn,
  action,
  label,
}: {
  id: number;
  defaultOn: boolean;
  action: (id: number, on: boolean) => Promise<void>;
  label?: string;
}) {
  const [on, setOn] = useState(defaultOn);
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      className={`toggle ${on ? 'on' : ''}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={pending}
      onClick={() => {
        const next = !on;
        setOn(next);
        startTransition(() => {
          action(id, next).catch(() => setOn(!next));
        });
      }}
    >
      <span className="knob" />
    </button>
  );
}
