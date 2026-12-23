import type { Database } from '@streamtool/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const species = {
  results: [
    { name: 'bulbasaur', url: 'https://pokeapi.co/api/v2/pokemon-species/1/' },
    { name: 'mr-mime', url: 'https://pokeapi.co/api/v2/pokemon-species/122/' },
  ],
};

function fakeDb() {
  const written: unknown[] = [];
  const db = {
    insert: () => ({
      values: (v: unknown) => ({
        onConflictDoUpdate: async () => {
          written.push(v);
        },
      }),
    }),
  } as unknown as Database;
  return { db, written };
}

describe('pokeball', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('stores a known species with its display name, and null to recall', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(species)));
    const { setActivePokemon, UnknownPokemonError } = await import('./pokeball.js');
    const { db, written } = fakeDb();

    expect(await setActivePokemon(db, 122)).toEqual({ id: 122, name: 'Mr Mime' });
    expect(await setActivePokemon(db, null)).toBeNull();
    await expect(setActivePokemon(db, 999)).rejects.toThrow(UnknownPokemonError);
    expect(written).toEqual([
      { id: 1, pokemonId: 122, name: 'Mr Mime' },
      { id: 1, pokemonId: null, name: null },
    ]);
  });

  it('retries the species list after a failed fetch', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(Response.json(species));
    vi.stubGlobal('fetch', fetch);
    const { listSpecies } = await import('./pokeball.js');

    await expect(listSpecies()).rejects.toThrow('HTTP 503');
    expect(await listSpecies()).toHaveLength(2);
  });

  it('never fetches a sprite for a non-numeric id', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { getSprite } = await import('./pokeball.js');

    expect(await getSprite(Number.NaN)).toBeNull();
    expect(await getSprite(-1)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
