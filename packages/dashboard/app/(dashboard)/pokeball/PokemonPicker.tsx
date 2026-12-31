'use client';

import type { PokeballKind } from '@streamtool/shared';
import { useRef, useState, useTransition } from 'react';
import { setPartySlot } from '@/lib/pokeball-actions';

interface Pokemon {
  id: number;
  name: string;
}

export interface PartySlot {
  ball: string;
  pokemon: Pokemon | null;
}

function Ball({ id, size }: { id: string; size: number }) {
  if (id === 'stream') return <span className="pokemon-stream-ball" aria-hidden="true" />;
  // biome-ignore lint/performance/noImgElement: tiny pixel picture, no optimizer wanted
  return <img src={`/api/pokeball-picture/${id}`} alt="" width={size} height={size} />;
}

const PAGE = 60;

export function PokemonPicker({
  species,
  party,
  balls,
}: {
  species: Pokemon[];
  party: PartySlot[];
  balls: readonly PokeballKind[];
}) {
  const [slot, setSlot] = useState(1);
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(PAGE);
  const grid = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const activeId = party[slot - 1]?.pokemon?.id ?? null;
  const currentBall = party[slot - 1]?.ball ?? 'stream';
  const ballName = balls.find((b) => b.id === currentBall)?.name;
  const term = search.trim().toLowerCase();
  const matches = term
    ? species.filter((s) => s.name.toLowerCase().includes(term) || String(s.id) === term)
    : species;

  function change(what: Parameters<typeof setPartySlot>[1]) {
    setError(null);
    startTransition(async () => {
      try {
        await setPartySlot(slot, what);
      } catch {
        setError("Couldn't save that. Check your role and that overlays is running.");
      }
    });
  }

  const pick = (pokemonId: number | null) => change({ pokemonId });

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
        <legend>Place to change</legend>
        {[1, 2, 3, 4, 5, 6].map((n) => {
          const inside = party[n - 1]?.pokemon;
          const ball = party[n - 1]?.ball ?? 'stream';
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
                <Ball id={ball} size={96} />
              )}
              <span>
                {n}. {inside ? inside.name : 'Empty'}
              </span>
            </button>
          );
        })}
      </fieldset>
      {[...new Set(balls.map((b) => b.group))].map((group) => (
        <fieldset key={group} className="pokemon-balls">
          <legend>{group === 'Yours' ? `Ball for place ${slot}: ${ballName}` : group}</legend>
          {balls
            .filter((b) => b.group === group)
            .map((b) => (
              <button
                key={b.id}
                type="button"
                title={b.name}
                aria-label={group === 'Hisui' ? `Hisui ${b.name}` : b.name}
                aria-pressed={b.id === currentBall}
                disabled={pending}
                onClick={() => change({ ball: b.id })}
              >
                <Ball id={b.id} size={48} />
              </button>
            ))}
        </fieldset>
      ))}
      <div className="pokemon-toolbar">
        <input
          type="search"
          aria-label="Search by name or number"
          placeholder="Search by name or number, Enter picks the first"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setShown(PAGE);
            grid.current?.scrollTo(0, 0);
          }}
        />
        <button
          type="button"
          className="btn"
          disabled={activeId === null || pending}
          onClick={() => pick(null)}
        >
          Empty place {slot}
        </button>
      </div>
      {error ? (
        <div className="callout danger" role="alert">
          {error}
        </div>
      ) : null}
      <div
        ref={grid}
        className="pokemon-grid"
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          // Two box heights early, so the next ones are there before the end is.
          if (shown < matches.length && scrollHeight - scrollTop < clientHeight * 3) {
            setShown(shown + PAGE);
          }
        }}
      >
        {matches.slice(0, shown).map((s) => (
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
          : `${matches.length} Pokemon${shown < matches.length ? ', scroll for more' : ''}.`}
      </p>
    </form>
  );
}
