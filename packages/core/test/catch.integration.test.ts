/** Real-Postgres tests of the catching game's money and time limits (row locks, atomic spend). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import {
  expireSpawns,
  getOpenSpawn,
  getPokedex,
  spawnPokemon,
  throwBall,
} from '../src/repo/catch.js';
import { adjustLoyaltyBalance, getLoyaltyBalance, getLoyaltyHistory } from '../src/repo/loyalty.js';
import { blockViewer, hideViewer, isViewerBlocked } from '../src/repo/screen.js';

const viewer = (n: number) => ({ platform: 'twitch', userId: `u${n}`, username: `viewer${n}` });
const PIKACHU = { id: 25, name: 'Pikachu' };
const ball = { cost: 10, rate: 0.5 };
const T0 = new Date('2030-01-01T12:00:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const hit = () => 0.1;
const miss = () => 0.9;

describe('catching game repo (real Postgres)', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await startTestDatabase();
  }, 60_000);
  afterAll(async () => {
    await t.stop();
  });
  beforeEach(async () => {
    await t.reset();
    for (const n of [1, 2]) {
      await adjustLoyaltyBalance(t.db, 'twitch', `u${n}`, `viewer${n}`, 100, 'seed');
    }
  });

  const balance = (n: number) => getLoyaltyBalance(t.db, 'twitch', `u${n}`);
  const throwAt = (n: number, seconds: number, rng = miss, maxThrows = 3) =>
    throwBall(t.db, viewer(n), ball, maxThrows, at(seconds), rng);

  it('has one wild Pokemon at a time', async () => {
    expect(await spawnPokemon(t.db, PIKACHU, 60, T0)).toMatchObject({ pokemonId: 25 });
    expect(await spawnPokemon(t.db, PIKACHU, 60, at(5))).toBeNull();
    expect(await spawnPokemon(t.db, PIKACHU, 60, at(61))).not.toBeNull();
  });

  it('charges nothing when nothing is there, and nothing after it has fled', async () => {
    expect((await throwAt(1, 0)).status).toBe('none');
    await spawnPokemon(t.db, PIKACHU, 60, T0);
    expect((await throwAt(1, 60)).status).toBe('none');
    expect(await balance(1)).toBe(100);
    expect(await expireSpawns(t.db, at(60))).toHaveLength(1);
    expect(await expireSpawns(t.db, at(61))).toHaveLength(0);
    expect(await getOpenSpawn(t.db, at(61))).toBeNull();
  });

  it('spends the ball, logs it, and adds a catch to the Pokedex', async () => {
    await spawnPokemon(t.db, PIKACHU, 60, T0);
    expect((await throwAt(1, 1)).status).toBe('escaped');
    expect((await throwAt(1, 2, hit)).status).toBe('caught');
    expect(await balance(1)).toBe(80);
    const reasons = (await getLoyaltyHistory(t.db, 'twitch', 'u1')).map((r) => r.reason);
    expect(reasons.filter((r) => r === 'catch')).toHaveLength(2);
    expect(await getPokedex(t.db, 'twitch', 'u1')).toMatchObject([{ pokemonId: 25, count: 1 }]);
    expect((await throwAt(2, 3, hit)).status).toBe('none');
    expect(await balance(2)).toBe(100);
  });

  it('counts a second catch of the same species instead of adding a row', async () => {
    await spawnPokemon(t.db, PIKACHU, 60, T0);
    await throwAt(1, 1, hit);
    await spawnPokemon(t.db, PIKACHU, 60, at(10));
    await throwAt(1, 11, hit);
    expect(await getPokedex(t.db, 'twitch', 'u1')).toMatchObject([{ count: 2 }]);
  });

  it('refuses a viewer who cannot pay and limits balls per spawn', async () => {
    await adjustLoyaltyBalance(t.db, 'twitch', 'u1', 'viewer1', -95, 'seed');
    await spawnPokemon(t.db, PIKACHU, 60, T0);
    expect((await throwAt(1, 1, hit)).status).toBe('poor');
    expect(await balance(1)).toBe(5);
    await throwAt(2, 2, miss, 2);
    await throwAt(2, 3, miss, 2);
    expect((await throwAt(2, 4, hit, 2)).status).toBe('limit');
    expect(await balance(2)).toBe(80);
  });

  it('gives a Pokemon to exactly one of two simultaneous throws and charges only real throws', async () => {
    await spawnPokemon(t.db, PIKACHU, 60, T0);
    const results = await Promise.all([throwAt(1, 1, hit), throwAt(2, 1, hit)]);
    expect(results.map((r) => r.status).sort()).toEqual(['caught', 'none']);
    expect((await balance(1)) + (await balance(2))).toBe(190);
  });

  it('keeps blocked viewers out until the block ends', async () => {
    await hideViewer(t.db, 'twitch', 'Viewer1');
    await blockViewer(t.db, 'twitch', { userId: 'u2', username: 'viewer2' }, at(30));
    expect(await isViewerBlocked(t.db, viewer(1), T0)).toBe(true);
    expect(await isViewerBlocked(t.db, viewer(2), T0)).toBe(true);
    expect(await isViewerBlocked(t.db, viewer(2), at(31))).toBe(false);
  });
});
