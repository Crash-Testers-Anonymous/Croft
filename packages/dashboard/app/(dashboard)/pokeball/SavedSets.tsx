'use client';

import { useState, useTransition } from 'react';
import {
  clearParty,
  deletePokeballSet,
  loadPokeballSet,
  savePokeballSet,
} from '@/lib/pokeball-actions';
import type { PartySlot } from './PokemonPicker';

export interface SavedSet {
  id: number;
  name: string;
  party: PartySlot[];
}

export function SavedSets({ sets, partyEmpty }: { sets: SavedSet[]; partyEmpty: boolean }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const trimmed = name.trim();
  const existing = sets.find((s) => s.name === trimmed);

  function run(action: () => Promise<void>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      try {
        await action();
        after?.();
      } catch {
        setError("That didn't work. Check your role and that overlays is running.");
      }
    });
  }

  return (
    <form
      className="form-card pokemon-picker"
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        if (!trimmed) return;
        if (existing && !window.confirm(`Replace the saved set "${trimmed}"?`)) return;
        run(() => savePokeballSet(trimmed));
      }}
    >
      <div className="pokemon-toolbar">
        <input
          type="text"
          aria-label="Name of the set"
          placeholder="Name of the game, for example Emerald"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="btn" disabled={!trimmed || pending}>
          {existing ? 'Update set' : 'Save party as set'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={partyEmpty || pending}
          onClick={() => {
            if (window.confirm('Empty all six places? Saved sets stay.')) run(clearParty);
          }}
        >
          Clear party
        </button>
      </div>
      {error ? (
        <div className="callout danger" role="alert">
          {error}
        </div>
      ) : null}
      {sets.length === 0 ? <p className="hint">No saved sets yet.</p> : null}
      <ul className="pokemon-sets">
        {sets.map((s) => (
          <li key={s.id}>
            <b>{s.name}</b>
            <span className="pokemon-set-party">
              {s.party.map(({ pokemon }, i) =>
                pokemon ? (
                  // biome-ignore lint/performance/noImgElement: tiny pixel sprite, no optimizer wanted
                  <img
                    // biome-ignore lint/suspicious/noArrayIndexKey: the place is the identity
                    key={i}
                    src={`/api/pokemon-sprite/${pokemon.id}`}
                    alt={pokemon.name}
                    title={pokemon.name}
                    width={48}
                    height={48}
                  />
                ) : null,
              )}
            </span>
            <button
              type="button"
              className="btn"
              aria-label={`Load ${s.name}`}
              disabled={pending}
              onClick={() =>
                run(
                  () => loadPokeballSet(s.id),
                  () => setName(s.name),
                )
              }
            >
              Load
            </button>
            <button
              type="button"
              className="link-btn"
              aria-label={`Delete ${s.name}`}
              disabled={pending}
              onClick={() => {
                if (window.confirm(`Delete the saved set "${s.name}"?`)) {
                  run(() => deletePokeballSet(s.id));
                }
              }}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </form>
  );
}
