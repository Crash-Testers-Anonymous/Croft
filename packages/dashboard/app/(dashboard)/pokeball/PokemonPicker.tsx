'use client';

import { useState, useTransition } from 'react';
import { setPartySlot } from '@/lib/pokeball-actions';

interface Pokemon {
  id: number;
  name: string;
}

const PAGE = 60;

export function PokemonPicker({
  species,
  party,
}: {
  species: Pokemon[];
  party: (Pokemon | null)[];
}) {
  const [slot, setSlot] = useState(1);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const activeId = party[slot - 1]?.id ?? null;
  const term = search.trim().toLowerCase();
  const matches = term
    ? species.filter((s) => s.name.toLowerCase().includes(term) || String(s.id) === term)
    : species;

  function pick(id: number | null) {
    setError(null);
    startTransition(async () => {
      try {
        await setPartySlot(slot, id);
      } catch {
        setError("Couldn't change the Pokemon. Check your role and that overlays is running.");
      }
    });
  }

  return (
    <form
      className="form-card pokemon-picker"
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        if (term && matches[0]) pick(matches[0].id);
      }}
    >
      <fieldset className="pokemon-party">
        <legend>Ball to change</legend>
        {[1, 2, 3, 4, 5, 6].map((n) => {
          const inside = party[n - 1];
          return (
            <button
              key={n}
              type="button"
              className={n === slot ? 'pokemon-tile active' : 'pokemon-tile'}
              aria-pressed={n === slot}
              onClick={() => setSlot(n)}
            >
              {inside ? (
                // biome-ignore lint/performance/noImgElement: tiny pixel sprite, no optimizer wanted
                <img src={`/api/pokemon-sprite/${inside.id}`} alt="" width={96} height={96} />
              ) : (
                <span className="pokemon-empty" aria-hidden="true" />
              )}
              <span>
                {n}. {inside ? inside.name : 'Empty'}
              </span>
            </button>
          );
        })}
      </fieldset>
      <div className="pokemon-toolbar">
        <input
          type="search"
          aria-label="Search by name or number"
          placeholder="Search by name or number, Enter picks the first"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          type="button"
          className="btn"
          disabled={activeId === null || pending}
          onClick={() => pick(null)}
        >
          Empty ball {slot}
        </button>
      </div>
      {error ? (
        <div className="callout danger" role="alert">
          {error}
        </div>
      ) : null}
      <div className="pokemon-grid">
        {matches.slice(0, PAGE).map((s) => (
          <button
            key={s.id}
            type="button"
            className={s.id === activeId ? 'pokemon-tile active' : 'pokemon-tile'}
            aria-pressed={s.id === activeId}
            disabled={pending}
            onClick={() => pick(s.id)}
          >
            {/* biome-ignore lint/performance/noImgElement: tiny pixel sprite, no optimizer wanted */}
            <img src={`/api/pokemon-sprite/${s.id}`} alt="" width={96} height={96} loading="lazy" />
            <span>
              #{s.id} {s.name}
            </span>
          </button>
        ))}
      </div>
      <p className="hint">
        {matches.length === 0
          ? 'No match.'
          : `Showing ${Math.min(PAGE, matches.length)} of ${matches.length}.`}
      </p>
    </form>
  );
}
