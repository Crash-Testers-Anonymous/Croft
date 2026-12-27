// The PR 63 review cases, fed with events built by the connectors' own normalize functions.
import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testAlert } from './alert-test.js';
import { checkVariant } from './alert-variants.js';
import { addFriend, findPeople, isFriend } from './shoutout-friends.js';
import { cardLength, EXPIRE_MS, GRACE_MS, nextAction, requestFor } from './shoutout-rules.js';
import {
  alertTextFiltered,
  filterEvent,
  recordBlock,
  refreshViewerFilter,
  setFilterState,
} from './viewer-filter.js';

// Non-literal so tsc does not pull other packages into this one's build.
const load = (path: string) => import(path);
const kick = await load('../../kick/src/normalize.js');
const twitch = await load('../../twitch/src/normalize.js');
const youtube = await load('../../youtube/src/events.js');
const tiktok = await load('../../tiktok/src/normalize.js');

// @ts-expect-error no types for the overlay script
await import('../public/overlays/alert-box/logic.js');
// biome-ignore lint/suspicious/noExplicitAny: the overlay script has no types
const logic = (globalThis as any).alertLogic;

let nextId = 0;
// biome-ignore lint/suspicious/noExplicitAny: connector drafts
const sent = (draft: any): StreamEvent => ({ id: `e${nextId++}`, timestamp: '', ...draft });

const kickGift = (n: number) =>
  sent(
    kick.subscribeGift({
      gifter: { id: 9, username: 'giver' },
      giftees: Array.from({ length: n }, (_, i) => ({ id: i, username: `g${i}` })),
    }),
  );
const twitchGift = (amount: number) =>
  sent(
    twitch.subscribeGift({
      gifterId: 'g1',
      gifterName: 'giver',
      gifterDisplayName: 'Giver',
      amount,
      tier: '1000',
      cumulativeAmount: amount,
      isAnonymous: false,
    }),
  );
const twitchSub = (i: number, isGift: boolean) =>
  sent(
    twitch.subscribe({
      userId: `r${i}`,
      userName: `r${i}`,
      userDisplayName: `R${i}`,
      tier: '1000',
      isGift,
    }),
  );
const youtubeItem = (channelId: string, snippet: object) =>
  sent(
    youtube.mapLiveChatMessageToEvent({
      id: `m${nextId}`,
      snippet,
      authorDetails: { channelId, displayName: channelId },
    }),
  );
const tiktokGift = (diamondCount: number) =>
  sent(
    tiktok.normalizeGift({
      user: { userId: 't1', uniqueId: 't', nickname: 'T' },
      giftId: '1',
      giftName: 'Rose',
      diamondCount,
      repeatCount: 1,
    }),
  );

function collect(options: object = {}) {
  const shown: StreamEvent[] = [];
  const queue = logic.createQueue({ show: (e: StreamEvent) => shown.push(e), ...options });
  return { queue, shown, drain: () => queue.done() };
}

describe('Kick gifts carry count', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('uses it for amount, tier, text and merging', () => {
    const gift = kickGift(5);
    expect(logic.amountOf(gift)).toBe(5);
    expect(logic.defaultTitle(gift)).toBe('giver gifted 5 sub(s)!');
    const variants = [{ id: 1, eventType: 'subscribe.gift', minAmount: 5, enabled: true }];
    expect(logic.pickVariant(variants, gift)?.id).toBe(1);
    const { queue, shown } = collect();
    queue.add(gift);
    queue.add(kickGift(3));
    vi.advanceTimersByTime(3000);
    expect(shown.map((e) => logic.amountOf(e))).toEqual([8]);
  });
});

describe('gift bombs', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(['gift first', 'recipients first'])('Twitch, %s: one alert', (order) => {
    const { queue, shown } = collect();
    const recipients = () => {
      for (let i = 0; i < 50; i++) queue.add(twitchSub(i, true));
    };
    if (order === 'recipients first') recipients();
    queue.add(twitchGift(50));
    if (order === 'gift first') recipients();
    vi.advanceTimersByTime(10_000);
    expect(shown.map((e) => e.type)).toEqual(['subscribe.gift']);
    expect(queue.size()).toBe(0);
  });

  it('still shows a sub that no gift accounts for', () => {
    const { queue, shown, drain } = collect();
    queue.add(twitchSub(1, false));
    queue.add(twitchSub(2, true));
    drain();
    vi.advanceTimersByTime(5000);
    expect(shown.map((e) => e.source.userId)).toEqual(['r1', 'r2']);
  });

  it('YouTube: the recipients of a membership gift are left out', () => {
    const { queue, shown } = collect();
    queue.add(
      youtubeItem('giver', {
        type: 'membershipGiftingEvent',
        membershipGiftingDetails: { giftMembershipsCount: 3 },
      }),
    );
    for (let i = 0; i < 3; i++) {
      queue.add(
        youtubeItem(`r${i}`, {
          type: 'giftMembershipReceivedEvent',
          giftMembershipReceivedDetails: { gifterChannelId: 'giver' },
        }),
      );
    }
    vi.advanceTimersByTime(10_000);
    expect(shown.map((e) => e.type)).toEqual(['gift']);
    expect(queue.size()).toBe(0);
  });

  it('a full queue gives up the least valuable alert, never a bigger one', () => {
    const { queue, shown, drain } = collect({ maxQueue: 2 });
    queue.add(twitchSub(0, false)); // on screen
    queue.add(twitchSub(1, false));
    queue.add(twitchSub(2, false));
    queue.add(twitchGift(20));
    vi.advanceTimersByTime(3000);
    queue.add(sent({ platform: 'twitch', type: 'follow', source: { userId: 'f' }, data: {} }));
    drain();
    drain();
    drain();
    expect(shown.map((e) => e.type)).toEqual(['subscribe', 'subscribe', 'subscribe.gift']);
  });
});

describe('volume and time on screen', () => {
  it('stays inside what an audio element accepts', () => {
    expect(logic.clampVolume(1.6)).toBe(1);
    expect(logic.clampVolume(-2)).toBe(0);
  });

  it('?duration=0 keeps meaning the default', () => {
    expect(logic.secondsFor('0', null, 0)).toBe(5);
    expect(logic.secondsFor('0', { seconds: 9 }, 0)).toBe(9);
    expect(logic.secondsFor('12', { seconds: 9 }, 7)).toBe(12);
  });
});

const word = {
  ruleType: 'word',
  pattern: 'badword',
  threshold: null,
  minLength: null,
  exemptAtLevel: 'vip' as const,
};

describe('the text filter is opt-in for alerts', () => {
  beforeEach(() =>
    setFilterState({ rules: [word], blocked: [], filterAllAlerts: false, variantTypes: [] }),
  );

  it('leaves built-in alerts alone until switched on or the type has a variant', () => {
    expect(alertTextFiltered('cheer')).toBe(false);
    const cheer = sent(twitch.cheer({ userId: 'u', bits: 5, message: 'badword' }));
    expect(filterEvent(cheer, alertTextFiltered('cheer'))).toBe(cheer);
    setFilterState({ variantTypes: ['cheer'] });
    expect(filterEvent(cheer, alertTextFiltered('cheer'))?.data).toMatchObject({ message: '' });
    expect(alertTextFiltered('follow')).toBe(false);
    setFilterState({ filterAllAlerts: true });
    expect(alertTextFiltered('follow')).toBe(true);
  });

  it('keeps the VIP exemption for text and name', () => {
    const event = sent({
      platform: 'twitch',
      type: 'superchat',
      source: { userId: 'v', displayName: 'badword' },
      data: { comment: 'badword', userLevel: 'vip' },
    });
    const out = filterEvent(event, true);
    expect(out?.source.displayName).toBe('badword');
    expect(out?.data).toMatchObject({ comment: 'badword' });
  });
});

describe('a refresh does not undo a block made while it was reading', () => {
  it('keeps the new block', async () => {
    setFilterState({ blocked: [] });
    const db = {
      transaction: async () => {},
      select: () => ({
        from: () => ({
          where: () => {
            // the block lands while the stale (empty) list is being read
            void recordBlock(db as unknown as Database, 'troll', true);
            return Object.assign(Promise.resolve([]), { limit: async () => [] });
          },
        }),
      }),
    };
    await refreshViewerFilter(db as unknown as Database);
    const follow = sent({ platform: 'twitch', type: 'follow', source: { userId: 'troll' } });
    expect(filterEvent({ ...follow, data: {} }, false)).toBeNull();
  });
});

describe('gift tiers per unit', () => {
  const variants = [
    { id: 1, eventType: 'gift', minAmount: 100, unit: 'coins', enabled: true },
    { id: 2, eventType: 'gift', minAmount: 5, unit: 'memberships', enabled: true },
  ];

  it('compares coins, memberships and money only with their own thresholds', () => {
    const memberships = youtubeItem('giver', {
      type: 'membershipGiftingEvent',
      membershipGiftingDetails: { giftMembershipsCount: 200 },
    });
    expect(logic.pickVariant(variants, memberships)?.id).toBe(2);
    expect(logic.pickVariant(variants, tiktokGift(200))?.id).toBe(1);
    expect(logic.pickVariant(variants, tiktokGift(10))).toBeNull();
    const throne = sent({ platform: 'throne', type: 'gift', data: { amount: 500 } });
    expect(logic.pickVariant(variants, throne)).toBeNull();
    expect(logic.unitOf(testAlert('gift', 5, null, 'memberships'))).toBe('memberships');
  });

  it('refuses a threshold without a unit', () => {
    const input = { eventType: 'gift', name: 'big', minAmount: 10 };
    expect(() => checkVariant(input)).toThrow(/coins/);
    expect(checkVariant({ ...input, config: { unit: 'coins' } }).config.unit).toBe('coins');
    expect(checkVariant({ ...input, eventType: 'cheer' }).config.unit).toBe('any');
  });
});

describe('shoutout queue', () => {
  const NOW = 2_000_000_000;
  const row = (id: number, status: string, ageMs: number, seconds?: number) => ({
    id,
    login: `c${id}`,
    status,
    createdAt: new Date(NOW - ageMs),
    startedAt: status === 'playing' ? new Date(NOW - ageMs) : null,
    card: seconds ? { seconds } : null,
  });

  it('is overdue by the real card length', () => {
    const settings = { clips: true, seconds: 30, cardSeconds: 45 };
    expect(cardLength(null, settings)).toBe(45);
    expect(cardLength({ seconds: 12 }, settings)).toBe(14);
    const playing = row(1, 'playing', 45_000, cardLength(null, settings));
    expect(nextAction([playing], NOW, 30, true).finish).toEqual([]);
    const short = row(1, 'playing', 14_000 + GRACE_MS + 1, 14);
    expect(nextAction([short], NOW, 90, true).finish).toEqual([1]);
  });

  it('keeps a waiting shoutout while the overlay is open', () => {
    const old = row(2, 'queued', EXPIRE_MS + 1);
    expect(nextAction([old], NOW, 30, true)).toEqual({ finish: [], start: 2 });
    expect(nextAction([row(2, 'queued', 3_600_000)], NOW, 30, false).finish).toEqual([]);
  });

  it('asks for a friend by id, not by name', () => {
    const event = sent({ platform: 'twitch', type: 'chat.first_message', source: {}, data: {} });
    expect(requestFor(event, {}, false)).toBeNull();
    expect(requestFor(event, {}, true)?.reason).toBe('friend');
  });

  it('cannot add or match somebody Croft has never seen', async () => {
    const nothing = async () => [];
    const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: nothing };
    const db = { select: () => chain, selectDistinctOn: () => chain } as unknown as Database;
    expect(await findPeople(db, 'nobody')).toEqual([]);
    expect(await addFriend(db, 'twitch', '404')).toBe(false);
    expect(await isFriend(db, 'twitch', '404')).toBe(false);
  });
});
