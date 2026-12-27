import { streamSessions } from '@streamtool/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { catchTick } from '../src/games/catch-game.js';
import { createAutomodRule, invalidateAutomodRulesCache } from '../src/repo/automod.js';
import { getOpenSpawn, spawnPokemon } from '../src/repo/catch.js';
import { adjustLoyaltyBalance, getLoyaltyBalance } from '../src/repo/loyalty.js';
import { setScreenSettings } from '../src/repo/screen.js';
import { harness } from './screen-steps.js';

const pokemon = { id: 25, name: 'Pikachu' };
const api = { listSpecies: async () => [pokemon, { id: 700, name: 'Sylveon' }] };

describe('catching game steps (real Postgres)', () => {
  let t: TestDatabase;
  let h: ReturnType<typeof harness>;
  beforeAll(async () => {
    t = await startTestDatabase();
    h = harness(t);
  }, 60_000);
  afterAll(async () => {
    await t.stop();
  });
  beforeEach(async () => {
    await t.reset();
    invalidateAutomodRulesCache();
    h.sent.length = 0;
    vi.restoreAllMocks();
    await adjustLoyaltyBalance(t.db, 'twitch', 'u1', 'viewer1', 100, 'seed');
  });

  const on = (extra: object = {}) => setScreenSettings(t.db, 'catch', { enabled: true, ...extra });
  const balance = () => getLoyaltyBalance(t.db, 'twitch', 'u1');

  it('does nothing and says nothing while switched off', async () => {
    await spawnPokemon(t.db, pokemon, 60);
    await h.run('catch.throw');
    await h.run('catch.pokedex');
    expect(h.sent).toEqual([]);
    expect(await balance()).toBe(100);
  });

  it('throws the named ball, shows it and announces the catch', async () => {
    await on();
    await spawnPokemon(t.db, pokemon, 60);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await h.run('catch.throw', { args: ['ultra'] });
    expect(await balance()).toBe(50);
    expect(h.overlay('catch')).toMatchObject([
      { type: 'catch.throw', data: { user: 'Viewer1', ball: 'ultra', caught: true } },
    ]);
    expect(h.replies()[0]).toContain('caught Pikachu');
    await h.run('catch.pokedex');
    expect(h.replies()[1]).toContain('1 species');
  });

  it('ignores viewers the automod would not put on screen', async () => {
    await on();
    await createAutomodRule(t.db, { name: 'w', ruleType: 'word', pattern: 'viewer1' });
    invalidateAutomodRulesCache();
    await spawnPokemon(t.db, pokemon, 60);
    await h.run('catch.throw');
    expect(h.sent).toEqual([]);
    expect(await balance()).toBe(100);
  });

  it('blocks a banned or timed-out viewer', async () => {
    await on();
    await spawnPokemon(t.db, pokemon, 60);
    await h.run('screen.block', { type: 'ban', data: { banDurationSeconds: 600 } });
    h.sent.length = 0;
    await h.run('catch.throw');
    expect(h.overlay('catch')).toEqual([]);
    expect(await balance()).toBe(100);
  });

  it('replies on Kick through the Kick connector', async () => {
    await on();
    await h.run('catch.pokedex', { platform: 'kick' });
    expect(h.sent).toMatchObject([{ target: 'kick', type: 'chat.send' }]);
  });

  it('spawns on schedule only while live, within the dex limit, and reports fleeing', async () => {
    const now = new Date();
    const later = (s: number) => new Date(now.getTime() + s * 1000);
    const tick = (at: Date) => catchTick({ db: t.db, publisher: h.publisher }, api, at);
    await on({ intervalMinutes: 5, durationSeconds: 60, maxDexId: 151 });
    await tick(now);
    expect(h.overlay('catch')).toEqual([]);
    await t.db.insert(streamSessions).values({ platform: 'twitch' });
    await tick(now);
    expect((await getOpenSpawn(t.db, now))?.pokemonId).toBe(25);
    await tick(later(61));
    await tick(later(120));
    await tick(later(301));
    expect(h.overlay('catch').map((e) => e.type)).toEqual([
      'catch.spawn',
      'catch.flee',
      'catch.spawn',
    ]);
  });
});
