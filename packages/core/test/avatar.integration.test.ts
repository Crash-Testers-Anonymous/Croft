import { clearAllCached } from '@streamtool/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { avatarsArrived } from '../src/plugins/builtin/screen-avatars.js';
import { createAutomodRule, invalidateAutomodRulesCache } from '../src/repo/automod.js';
import { avatarsOnScreen, forgetAllAvatars, seeAvatar, wearOutfit } from '../src/repo/avatars.js';
import { adjustLoyaltyBalance, getLoyaltyBalance } from '../src/repo/loyalty.js';
import { setScreenSettings } from '../src/repo/screen.js';
import { harness } from './screen-steps.js';

const who = (n: number) => ({ platform: 'twitch', userId: `u${n}`, username: `viewer${n}` });
const source = (n: number) => ({
  userId: `u${n}`,
  username: `viewer${n}`,
  displayName: `Viewer${n}`,
});
const NOW = new Date('2030-01-01T12:00:00Z');
const at = (min: number) => new Date(NOW.getTime() + min * 60_000);

describe('stream avatars (real Postgres)', () => {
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
    clearAllCached();
    forgetAllAvatars();
    h.sent.length = 0;
  });

  const on = (extra: object = {}) =>
    setScreenSettings(t.db, 'avatars', { enabled: true, ...extra });
  const say = async (n: number, text = 'hi') => {
    await h.run('avatar.seen', { type: 'chat.message', source: source(n), data: { text } });
    await avatarsArrived();
  };
  const hug = (n: number, target: string) =>
    h.run('avatar.hug', { source: source(n), args: [target] });
  const hugs = () => h.overlay('avatars').filter((e) => e.data.action === 'hug');

  it('shows the most recent chatters only, up to the limit, and forgets idle ones', async () => {
    for (const n of [1, 2, 3]) await seeAvatar(t.db, who(n), `Viewer${n}`, at(n));
    expect((await avatarsOnScreen(t.db, 10, 2, at(4))).map((a) => a.userId)).toEqual(['u3', 'u2']);
    expect((await avatarsOnScreen(t.db, 10, 5, at(11.5))).map((a) => a.userId)).toEqual([
      'u3',
      'u2',
    ]);
  });

  it('walks in whoever chats, unless off, hidden or caught by automod', async () => {
    await say(1);
    expect(h.sent).toEqual([]);
    await on();
    await say(1);
    expect(h.overlay('avatars')).toMatchObject([
      { type: 'avatar.seen', data: { id: 'twitch:u1', name: 'Viewer1', outfit: 'default' } },
    ]);
    await createAutomodRule(t.db, { name: 'w', ruleType: 'word', pattern: 'badword' });
    invalidateAutomodRulesCache();
    await say(2, 'a badword here');
    await h.run('screen.block', { type: 'timeout', source: source(3), data: {} });
    await say(3);
    expect(h.overlay('avatars').filter((e) => e.type === 'avatar.seen')).toHaveLength(1);
    expect(await avatarsOnScreen(t.db, 10, 10, new Date())).toHaveLength(1);
  });

  it('jumps and dances', async () => {
    await on();
    await h.run('avatar.jump');
    await h.run('avatar.dance');
    expect(h.overlay('avatars').map((e) => e.data.action)).toEqual(['jump', 'dance']);
  });

  it('hugs only someone on screen who has not opted out', async () => {
    await on();
    await hug(1, '@viewer2');
    expect(hugs()).toEqual([]);
    await say(2);
    await hug(1, '@Viewer2');
    expect(hugs()).toMatchObject([{ data: { id: 'twitch:u1', targetId: 'twitch:u2' } }]);
    await h.run('avatar.hugs', { source: source(2), args: ['off'] });
    await hug(1, 'viewer2');
    expect(hugs()).toHaveLength(1);
    await hug(1, 'viewer1');
    expect(hugs()).toHaveLength(1);
    await on({ hugs: false });
    await say(3);
    await hug(1, 'viewer3');
    expect(hugs()).toHaveLength(1);
  });

  it('charges for an outfit once, even when bought twice at the same moment', async () => {
    await adjustLoyaltyBalance(t.db, 'twitch', 'u1', 'viewer1', 1500, 'seed');
    await seeAvatar(t.db, who(1), 'Viewer1', NOW);
    const both = await Promise.all([
      wearOutfit(t.db, who(1), 'crown', 1000),
      wearOutfit(t.db, who(1), 'crown', 1000),
    ]);
    expect(both.sort()).toEqual(['bought', 'worn']);
    expect(await wearOutfit(t.db, who(1), 'default', 0)).toBe('worn');
    expect(await wearOutfit(t.db, who(1), 'crown', 1000)).toBe('worn');
    expect(await wearOutfit(t.db, who(1), 'wizard', 750)).toBe('poor');
    expect(await getLoyaltyBalance(t.db, 'twitch', 'u1')).toBe(500);
  });

  it('buys and wears an outfit from chat', async () => {
    await on({ outfitPrices: { cap: 20 } });
    await adjustLoyaltyBalance(t.db, 'twitch', 'u1', 'viewer1', 30, 'seed');
    await h.run('avatar.outfit', { args: ['cap'] });
    expect(await getLoyaltyBalance(t.db, 'twitch', 'u1')).toBe(10);
    expect(h.overlay('avatars').at(-1)?.data).toMatchObject({ outfit: 'cap' });
    await h.run('avatar.outfit', { args: ['nonsense'] });
    expect(h.replies().at(-1)).toContain('cap (yours), glasses (150');
  });
});
