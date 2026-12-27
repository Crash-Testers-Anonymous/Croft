'use client';

import { useState, useTransition } from 'react';
import { addShoutoutFriend, type Person, searchPeople } from '@/lib/alerts-actions';

/** Streamer friends are picked from people Croft has seen, so the platform user id is stored. */
export function FriendPicker() {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Person[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = (job: () => Promise<void>) =>
    startTransition(async () => {
      try {
        await job();
      } catch {
        setStatus('Could not reach the overlays service.');
      }
    });

  return (
    <form
      className="form-card"
      action={() =>
        run(async () => {
          const found = await searchPeople(query);
          setMatches(found);
          setStatus(
            found.length
              ? null
              : `Nobody Croft has seen matches “${query}”. They have to chat once first.`,
          );
        })
      }
    >
      <div className="field">
        <label htmlFor="friend_q">Add a friend by display name</label>
        <input
          id="friend_q"
          required
          maxLength={40}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <button type="submit" className="btn" disabled={pending}>
        Search
      </button>
      {matches.map((person) => (
        <button
          key={`${person.platform}:${person.userId}`}
          type="button"
          className="link-btn"
          disabled={pending}
          onClick={() =>
            run(async () => {
              await addShoutoutFriend(person.platform, person.userId);
              setMatches([]);
              setStatus(`Added ${person.displayName}.`);
            })
          }
        >
          Add {person.displayName} ({person.platform}, {person.username})
        </button>
      ))}
      {status ? <div className="hint">{status}</div> : null}
    </form>
  );
}
