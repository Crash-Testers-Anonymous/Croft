import type { StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import {
  cleanName,
  type Effect,
  effectForPayment,
  effectWords,
  paymentOf,
  pointsInstead,
  priceProblem,
  type RequestFacts,
  requestProblem,
  type Settings,
  toTipUnits,
} from './rules.js';

const settings = {
  enabled: true,
  paused: false,
  allowOffline: false,
  maxQueue: 5,
  pointsPerBit: 2,
  pointsPerTip: 100,
  pointsPerSub: 500,
} as Settings;
const effect = {
  id: 1,
  key: 'mob',
  name: 'Mob',
  enabled: true,
  guestAllowed: true,
  minLevel: 'everyone',
  viewerLimit: null,
  priceBits: 100,
  priceTip: 5,
  onSub: false,
  onGiftSubs: null,
} as Effect;
const facts: RequestFacts = {
  settings,
  effect,
  method: 'points',
  live: true,
  level: 'everyone',
  blocked: false,
  fromGuest: false,
  open: 0,
  viewerCount: 0,
  cooldownLeft: 0,
};
const event = (type: string, data: Record<string, unknown>, platform = 'twitch') =>
  ({ id: 'e1', type, platform, data }) as unknown as StreamEvent;

describe('requestProblem', () => {
  it('lets a normal request through', () => expect(requestProblem(facts)).toBeNull());

  it.each<[string, Partial<RequestFacts>, string]>([
    ['switched off', { settings: { ...settings, enabled: false } }, 'off'],
    ['paused', { settings: { ...settings, paused: true } }, 'paused'],
    ['offline', { live: false }, 'offline'],
    ['blocked viewer', { blocked: true }, 'cannot'],
    ['effect off', { effect: { ...effect, enabled: false } }, 'switched off'],
    ['level', { effect: { ...effect, minLevel: 'vip' }, level: 'subscriber' }, 'vips and up'],
    ['limit', { effect: { ...effect, viewerLimit: 2 }, viewerCount: 2 }, '2x this stream'],
    ['cooldown', { cooldownLeft: 9 }, '9s'],
    ['full queue', { open: 5 }, 'full'],
    [
      'guest without permission',
      { fromGuest: true, effect: { ...effect, guestAllowed: false } },
      'guest chats',
    ],
  ])('refuses: %s', (_name, change, text) => {
    expect(requestProblem({ ...facts, ...change })).toContain(text);
  });

  it('runs offline only when that is switched on', () => {
    const change = { live: false, settings: { ...settings, allowOffline: true } };
    expect(requestProblem({ ...facts, ...change })).toBeNull();
  });
  it('lets the right level and one under the limit through', () => {
    const e = { ...effect, minLevel: 'vip', viewerLimit: 2 };
    expect(requestProblem({ ...facts, effect: e, level: 'moderator', viewerCount: 1 })).toBeNull();
  });
  it('queues somebody who already paid money instead of refusing for cooldown or queue', () => {
    expect(requestProblem({ ...facts, method: 'bits', cooldownLeft: 9, open: 99 })).toBeNull();
    expect(requestProblem({ ...facts, method: 'bits', blocked: true })).not.toBeNull();
  });
  it('lets the try-out button work offline, but not while paused', () => {
    expect(requestProblem({ ...facts, method: 'test', live: false })).toBeNull();
    const paused = { ...settings, paused: true };
    expect(requestProblem({ ...facts, method: 'test', settings: paused })).toBe(
      'game effects are paused',
    );
  });
});

describe('paymentOf', () => {
  it('counts bits once: with the chat message, not again with the cheer event', () => {
    const data = { bits: 100, text: 'Cheer100 mob zombie', messageId: 'm1' };
    expect(paymentOf(event('chat.message', data), {})).toMatchObject({
      method: 'bits',
      amount: 100,
      ref: 'twitch:m1',
      words: ['mob', 'zombie'],
    });
    expect(paymentOf(event('cheer', { bits: 100, message: 'mob' }), {})).toBeNull();
  });
  it('sees no payment in ordinary chat', () => {
    expect(paymentOf(event('chat.message', { text: 'mob' }), {})).toBeNull();
    expect(paymentOf(event('chat.message', { text: 'mob', bits: 5 }, 'kick'), {})).toBeNull();
  });
  it('converts Super Chats and tips, and does not guess an unknown currency', () => {
    const chat = { amountMicros: '5000000', currency: 'USD', comment: '!effect mob' };
    expect(paymentOf(event('superchat', chat, 'youtube'), {})).toMatchObject({
      method: 'tip',
      amount: 5,
      explicit: true,
    });
    expect(toTipUnits(149, 'JPY', {})).toBeCloseTo(1);
    expect(toTipUnits(10, 'EUR', { 'donation.currency.EUR': 2 })).toBe(5);
    expect(toTipUnits(10, 'XYZ', {})).toBeNull();
    expect(toTipUnits(-1, 'USD', {})).toBeNull();
  });
  it('counts a gift bomb once, for the giver', () => {
    expect(paymentOf(event('subscribe', { isGift: true }), {})).toBeNull();
    expect(paymentOf(event('subscribe', { isGift: false }), {})?.method).toBe('sub');
    expect(paymentOf(event('subscribe.gift', { total: 5 }), {})?.amount).toBe(5);
    expect(paymentOf(event('subscribe.gift', {}, 'youtube'), {})).toBeNull();
    expect(paymentOf(event('gift', { giftCount: 3 }, 'youtube'), {})?.method).toBe('gift_sub');
  });
  it('needs a redemption id, because that is what makes it unique', () => {
    expect(paymentOf(event('redeem', { rewardTitle: 'Mob' }), {})).toBeNull();
    const redeem = paymentOf(event('redeem', { redemptionId: 'r1', rewardTitle: 'Mob' }), {});
    expect(redeem?.ref).toBe('redemption:r1');
  });
});

describe('finding and pricing the effect of a payment', () => {
  const pay = (over: object) => ({
    method: 'bits' as const,
    amount: 100,
    ref: 'x',
    words: [],
    explicit: false,
    ...over,
  });
  it('only reads the effect at the start or after !effect', () => {
    expect(effectWords('that mob though').words[0]).toBe('that');
    expect(effectWords('please !effect mob')).toEqual({ words: ['mob'], explicit: true });
  });
  it('matches rewards and gifts by name, never an empty one', () => {
    const list = [
      { ...effect, rewardTitle: 'Spawn a Mob!', giftName: null },
      { ...effect, id: 2, rewardTitle: '', giftName: 'Rose' },
    ] as Effect[];
    const find = (over: object) => effectForPayment(pay(over), list)?.id;
    expect(find({ method: 'channel_points', rewardTitle: 'spawn a mob' })).toBe(1);
    expect(find({ method: 'channel_points', rewardTitle: '' })).toBeUndefined();
    expect(find({ method: 'gift', giftName: 'rose' })).toBe(2);
  });
  it('takes the biggest gift sub step that was reached', () => {
    const list = [1, 5, 20].map((n) => ({ ...effect, id: n, onGiftSubs: n })) as Effect[];
    const find = (amount: number) =>
      effectForPayment(pay({ method: 'gift_sub', amount }), list)?.id;
    expect([find(1), find(7), find(100)]).toEqual([1, 5, 20]);
    expect(effectForPayment(pay({ method: 'gift_sub', amount: 0 }), list)).toBeNull();
  });
  it('knows when it is not enough', () => {
    expect(priceProblem(effect, pay({}))).toBeNull();
    expect(priceProblem(effect, pay({ amount: 99 }))).toContain('100 bits');
    expect(priceProblem({ ...effect, priceBits: null }, pay({}))).toContain('cannot');
    expect(priceProblem(effect, pay({ method: 'tip', amount: 4.996 }))).toBeNull();
    expect(priceProblem(effect, pay({ method: 'tip', amount: 4.9 }))).toContain('5');
  });
});

describe('pointsInstead', () => {
  it.each([
    ['bits', 100, 200],
    ['tip', 5, 500],
    ['sub', 1, 500],
    ['gift_sub', 3, 1500],
    ['gift', 100, 100],
    ['channel_points', 1000, 250],
    ['test', 10, 0],
  ] as const)('%s of %d gives %d', (method, amount, points) => {
    expect(pointsInstead(method, amount, 250, settings)).toBe(points);
  });
});

describe('cleanName', () => {
  it('makes a name safe to say and show', () => {
    expect(cleanName('/ban someone')).toBe('ban someone');
    expect(cleanName('a\nb\u0007')).toBe('ab');
    expect(cleanName('  ')).toBe('A viewer');
    expect([...cleanName('🎮'.repeat(60))]).toHaveLength(25);
  });
});
