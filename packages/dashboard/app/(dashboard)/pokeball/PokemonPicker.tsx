'use client';

import { useState, useTransition } from 'react';
import { setActivePokemon } from '@/lib/pokeball-actions';

interface Pokemon {
  id: number;
  name: string;
}

const PAGE = 60;

export function PokemonPicker({
  species,
  activeId,
}: {
  species: Pokemon[];
  activeId: number | null;
}) {
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const term = search.trim().toLowerCase();
  const matches = term
    ? species.filter((s) => s.name.toLowerCase().includes(term) || String(s.id) === term)
    : species;

  function pick(id: number | null) {
    setError(null);
    startTransition(async () => {
      try {
        await setActivePokemon(id);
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
          Recall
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
