import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { bestToday, playDrop, voidDrop } from '../src/repo/drop.js';
import { adjustLoyaltyBalance, getLoyaltyBalance, getLoyaltyHistory } from '../src/repo/loyalty.js';
import { setScreenSettings } from '../src/repo/screen.js';
import { harness } from './screen-steps.js';

const me = { platform: 'twitch', userId: 'u1', username: 'viewer1' };
const NOW = new Date('2030-01-01T12:00:00Z');
const at = (s: number) => new Date(NOW.getTime() + s * 1000);

describe('drop game (real Postgres)', () => {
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
    h.sent.length = 0;
    vi.restoreAllMocks();
    await adjustLoyaltyBalance(t.db, 'twitch', 'u1', 'viewer1', 100, 'seed');
  });

  const settings = (extra: object = {}) =>
    setScreenSettings(t.db, 'drop', { enabled: true, entryCost: 10, ...extra });
  const balance = () => getLoyaltyBalance(t.db, 'twitch', 'u1');
  const play = async (now: Date, score = 40) =>
    playDrop(t.db, me, 'parachute', await settings(), 1, () => score, now);

  it('takes the entry, pays the score and remembers the best of the day', async () => {
    const first = await play(NOW, 40);
    expect(first).toMatchObject({ status: 'ok', score: 40, best: true });
    expect(await balance()).toBe(130);
    expect(await play(at(61), 15)).toMatchObject({ status: 'ok', best: false });
    expect(await bestToday(t.db, '2030-01-01')).toMatchObject({ username: 'viewer1', score: 40 });
    expect(await bestToday(t.db, '2030-01-02')).toBeNull();
  });

  it('holds a viewer to the cooldown, also when two arrive together', async () => {
    const results = await Promise.all([play(NOW), play(NOW)]);
    expect(results.map((r) => r.status).sort()).toEqual(['cooldown', 'ok']);
    expect((await play(at(59))).status).toBe('cooldown');
    expect((await play(at(60))).status).toBe('ok');
    expect(await balance()).toBe(160);
  });

  it('refuses a viewer who cannot pay the entry', async () => {
    await adjustLoyaltyBalance(t.db, 'twitch', 'u1', 'viewer1', -95, 'seed');
    expect((await play(NOW)).status).toBe('poor');
    expect(await balance()).toBe(5);
  });

  it('gives the entry back and takes the prize back, in the ledger, when a drop is voided', async () => {
    const result = await play(NOW, 40);
    if (result.status !== 'ok') throw new Error('no throw');
    await voidDrop(t.db, me, result.id, 10);
    await voidDrop(t.db, me, result.id, 10);
    expect(await balance()).toBe(100);
    const reasons = (await getLoyaltyHistory(t.db, 'twitch', 'u1')).map((r) => r.reason);
    expect(reasons).toContain('drop-refund');
    expect(reasons).toContain('drop-void');
  });

  it('shows the drop with a server-decided landing that matches the points', async () => {
    await settings({ entryCost: 0, maxPoints: 100 });
    await h.run('drop.parachute');
    const [drop] = h.overlay('drop');
    expect(drop.type).toBe('drop.start');
    const data = drop.data as { landing: number; target: number; score: number; seed: number };
    expect(data.score).toBe(
      Math.round(100 * Math.max(0, 1 - Math.abs(data.landing - data.target) / 0.4)),
    );
    expect(await balance()).toBe(100 + data.score);
  });

  it('uses a Twitch emote typed after the command, and only https pictures', async () => {
    await settings({ entryCost: 0 });
    await h.run('drop.plinko', {
      args: ['Kappa'],
      data: { args: ['Kappa'], rawText: '!plinko Kappa', emoteOffsets: { '25': ['8-12'] } },
    });
    expect(h.overlay('drop')[0].data).toMatchObject({
      kind: 'plinko',
      picture: { url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/3.0' },
    });
    await h.run('drop.parachute', {
      source: {
        userId: 'u2',
        username: 'v2',
        displayName: 'v2',
        avatarUrl: 'javascript:alert(1)',
      },
    });
    expect((h.overlay('drop')[1].data.picture as { url?: string }).url).toBeUndefined();
  });

  it('does nothing while off, or for a game that is switched off', async () => {
    await h.run('drop.parachute');
    await settings({ plinko: false });
    await h.run('drop.plinko');
    expect(h.sent).toEqual([]);
    expect(await balance()).toBe(100);
  });
});
