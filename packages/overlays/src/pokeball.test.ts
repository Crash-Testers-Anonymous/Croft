import type { Database } from '@streamtool/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const species = {
  results: [
    { name: 'bulbasaur', url: 'https://pokeapi.co/api/v2/pokemon-species/1/' },
    { name: 'mr-mime', url: 'https://pokeapi.co/api/v2/pokemon-species/122/' },
  ],
};

/** Rows as the table holds them: the id is the ball. */
function fakeDb() {
  const rows = new Map<number, Record<string, unknown>>();
  const db = {
    select: () => ({ from: async () => [...rows.values()] }),
    insert: () => ({
      values: (v: { id: number }) => ({
        onConflictDoUpdate: async () => {
          rows.set(v.id, v);
        },
      }),
    }),
  } as unknown as Database;
  return { db };
}

describe('pokeball', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('changes one ball and leaves the other five alone', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(species)));
    const { setPartySlot, getParty, UnknownPokemonError } = await import('./pokeball.js');
    const { db } = fakeDb();
    const mime = { id: 122, name: 'Mr Mime' };
    const bulba = { id: 1, name: 'Bulbasaur' };

    expect(await getParty(db)).toEqual([null, null, null, null, null, null]);
    await setPartySlot(db, 1, 122);
    expect(await setPartySlot(db, 6, 1)).toEqual([mime, null, null, null, null, bulba]);
    expect(await setPartySlot(db, 1, null)).toEqual([null, null, null, null, null, bulba]);
    await expect(setPartySlot(db, 2, 999)).rejects.toThrow(UnknownPokemonError);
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
