/** Saved sets of the pokeball overlay, on a real Postgres. */
import { pokeballState } from '@streamtool/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { clearParty, deleteSet, getParty, listSets, loadSet, saveSet } from '../src/pokeball.js';

const EMPTY = { ball: 'stream', pokemon: null };

describe('saved pokeball sets', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await startTestDatabase();
  }, 90_000);
  afterAll(async () => {
    await t.stop();
  });
  beforeEach(async () => {
    await t.reset();
    await t.db.insert(pokeballState).values([
      { id: 1, pokemonId: 25, name: 'Pikachu', ball: 'ultra-ball' },
      { id: 6, pokemonId: 1, name: 'Bulbasaur' },
    ]);
  });

  it('loads the whole party back, balls and empty places included', async () => {
    const party = await getParty(t.db);
    const { id } = await saveSet(t.db, 'Emerald');
    await clearParty(t.db);
    // Not in the set, so loading has to take it off again.
    await t.db.insert(pokeballState).values({ id: 3, pokemonId: 7, name: 'Squirtle' });

    expect(await loadSet(t.db, id)).toEqual(party);
    expect(await getParty(t.db)).toEqual(party);
  });

  it('clears the Pokemon, and keeps the balls and the saved sets', async () => {
    const saved = await saveSet(t.db, 'Emerald');
    expect(await clearParty(t.db)).toEqual([
      { ball: 'ultra-ball', pokemon: null },
      ...Array(5).fill(EMPTY),
    ]);
    expect(await listSets(t.db)).toEqual([saved]);
  });

  it('replaces a set that has the name already', async () => {
    const first = await saveSet(t.db, 'Randomizer');
    await clearParty(t.db);
    const second = await saveSet(t.db, 'Randomizer');
    expect(second.id).toBe(first.id);
    expect(await listSets(t.db)).toEqual([second]);
    expect(second.party.every((s) => s.pokemon === null)).toBe(true);
  });

  it('deletes one set and leaves the party and the others alone', async () => {
    const party = await getParty(t.db);
    const a = await saveSet(t.db, 'Emerald');
    const b = await saveSet(t.db, 'Randomizer');
    expect(await deleteSet(t.db, b.id)).toBe(true);
    expect(await deleteSet(t.db, b.id)).toBe(false);
    expect(await loadSet(t.db, b.id)).toBeNull();
    expect(await listSets(t.db)).toEqual([a]);
    expect(await getParty(t.db)).toEqual(party);
  });
});
