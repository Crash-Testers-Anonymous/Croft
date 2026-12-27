'use client';

import { useState, useTransition } from 'react';
import { shoutOutNow } from '@/lib/alerts-actions';

export function ShoutoutForm() {
  const [status, setStatus] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="form-card"
      action={(formData) =>
        startTransition(async () => {
          try {
            const r = await shoutOutNow(formData);
            if (!r.queued) setStatus('Not queued: already waiting, or the name is blocked.');
            else setStatus(r.open ? 'Queued.' : 'Queued, but the shoutout overlay is not open.');
          } catch {
            setStatus('Could not queue it. Check the channel name.');
          }
        })
      }
    >
      <div className="field">
        <label htmlFor="so_login">Twitch channel</label>
        <input id="so_login" name="login" required maxLength={26} />
      </div>
      <button type="submit" className="btn primary" disabled={pending}>
        Shout out now
      </button>
      {status ? <div className="hint">{status}</div> : null}
    </form>
  );
}
