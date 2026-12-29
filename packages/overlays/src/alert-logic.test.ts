import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testAlert } from './alert-test.js';

// A plain browser script: importing it sets globalThis.alertLogic.
// @ts-expect-error no types for the overlay script
await import('../public/overlays/alert-box/logic.js');
// biome-ignore lint/suspicious/noExplicitAny: the overlay script has no types
const logic = (globalThis as any).alertLogic;

const event = (type: string, data: object = {}, userId = 'u1') => ({
  id: `${type}-${userId}`,
  type,
  platform: 'twitch',
  source: { userId, username: userId, displayName: userId },
  data,
});
const variant = (id: number, minAmount: number, extra: object = {}) => ({
  id,
  eventType: 'cheer',
  minAmount,
  enabled: true,
  ...extra,
});

describe('alert amounts and tiers', () => {
  it('reads the amount each platform sends', () => {
    expect(logic.amountOf(event('cheer', { bits: 500 }))).toBe(500);
    expect(logic.amountOf(event('subscribe', { tier: '3000' }))).toBe(3);
    expect(logic.amountOf(event('subscribe', {}))).toBe(1);
    expect(logic.amountOf(event('superchat', { amountMicros: '5000000' }))).toBe(5);
    expect(logic.amountOf(event('gift', { diamondCount: 10, repeatCount: 3 }))).toBe(30);
    expect(logic.amountOf(event('gift', { giftCount: 5 }))).toBe(5);
    expect(logic.amountOf(event('subscribe.milestone', { memberMonths: 7 }))).toBe(7);
    expect(logic.amountOf(event('donation', { amount: '12.5' }))).toBe(12.5);
    expect(logic.amountOf(event('raid', { viewers: 40 }))).toBe(40);
  });

  const variants = [variant(1, 0), variant(2, 100), variant(3, 1000), variant(4, 1000)];

  it('picks the highest tier reached', () => {
    expect(logic.pickVariant(variants, event('cheer', { bits: 99 })).id).toBe(1);
    expect(logic.pickVariant(variants, event('cheer', { bits: 100 })).id).toBe(2);
    expect(logic.pickVariant(variants, event('cheer', { bits: 999 })).id).toBe(2);
  });

  it('picks at random within a tier', () => {
    expect(logic.pickVariant(variants, event('cheer', { bits: 5000 }), () => 0).id).toBe(3);
    expect(logic.pickVariant(variants, event('cheer', { bits: 5000 }), () => 0.99).id).toBe(4);
  });

  it('skips disabled variants, other types and amounts below every tier', () => {
    const list = [variant(1, 100), variant(2, 0, { enabled: false })];
    expect(logic.pickVariant(list, event('cheer', { bits: 5 }))).toBeNull();
    expect(logic.pickVariant(list, event('raid', { viewers: 500 }))).toBeNull();
    expect(logic.pickVariant([], event('cheer', { bits: 5 }))).toBeNull();
  });

  it('a test alert forces its variant, even a disabled one', () => {
    const list = [variant(1, 0), variant(2, 100, { enabled: false })];
    expect(logic.pickVariant(list, event('cheer', testAlert('cheer', 0, 2).data)).id).toBe(2);
  });
});

describe('alert texts', () => {
  it('keeps the built-in sentences', () => {
    expect(logic.defaultTitle(event('follow'))).toBe('u1 followed!');
    expect(logic.defaultTitle(event('cheer', { bits: 100 }))).toBe('u1 cheered 100 bits!');
    expect(logic.defaultTitle(event('subscribe.gift', { total: 3 }))).toBe('u1 gifted 3 sub(s)!');
  });

  it('fills placeholders once, so a viewer cannot inject another one', () => {
    const values = logic.valuesFor(event('cheer', { bits: 100, message: '{name} {amount}' }));
    expect(logic.render('{name}: {amount} - {message} {nope}', values)).toBe(
      'u1: 100 - {name} {amount} {nope}',
    );
  });

  it('shows money with its currency and limits viewer text', () => {
    expect(logic.valuesFor(event('donation', { amount: 5, currency: 'EUR' })).amount).toBe('5 EUR');
    expect(logic.valuesFor(event('cheer', { message: 'x'.repeat(999) })).message).toHaveLength(300);
  });
});

describe('alert queue', () => {
  let shown: ReturnType<typeof event>[];
  let queue: ReturnType<typeof logic.createQueue>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    shown = [];
    queue = logic.createQueue({ show: (e: ReturnType<typeof event>) => shown.push(e) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const drain = () => {
    for (let i = 0; i < 50; i++) queue.done();
  };

  it('shows one at a time and holds at most 20 waiting', () => {
    for (let i = 0; i < 40; i++) queue.add(event('follow', {}, `u${i}`));
    expect(shown).toHaveLength(1);
    expect(queue.size()).toBe(20);
  });

  it('merges a gift train from one gifter', () => {
    queue.add(event('subscribe.gift', { total: 1 }));
    vi.advanceTimersByTime(2000);
    queue.add(event('subscribe.gift', { total: 4 }));
    vi.advanceTimersByTime(2999);
    expect(shown).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(shown.map((e) => (e.data as { total: number }).total)).toEqual([5]);
  });

  it('pauses, resumes and clears, pending gifts included', () => {
    queue.pause();
    queue.add(event('follow'));
    expect(shown).toHaveLength(0);
    queue.resume();
    expect(shown).toHaveLength(1);
    queue.add(event('follow', {}, 'u2'));
    queue.add(event('subscribe.gift', {}, 'u3'));
    queue.clear();
    vi.advanceTimersByTime(5000);
    drain();
    expect(shown).toHaveLength(1);
  });

  it('knows whose alert is on screen, and drops a held gift of a blocked user', () => {
    queue.add(event('follow', {}, 'bad'));
    expect(queue.isShowingOf('bad')).toBe(true);
    expect(queue.isShowingOf('good')).toBe(false);
    queue.add(event('subscribe.gift', {}, 'bad'));
    queue.block('bad');
    vi.advanceTimersByTime(5000);
    drain();
    expect(shown).toHaveLength(1);
    expect(queue.isShowingOf('bad')).toBe(false);
  });

  it('drops queued and later alerts from a blocked user, until unblocked', () => {
    queue.add(event('follow', {}, 'first'));
    queue.add(event('follow', {}, 'bad'));
    queue.block('bad');
    queue.add(event('cheer', {}, 'bad'));
    drain();
    expect(shown).toHaveLength(1);
    queue.unblock('bad');
    queue.add(event('follow', {}, 'bad'));
    expect(shown).toHaveLength(2);
  });

  it('removes one queued alert by id', () => {
    queue.add(event('follow', {}, 'a'));
    queue.add(event('follow', {}, 'b'));
    queue.remove('follow-b');
    drain();
    expect(shown).toHaveLength(1);
  });
});
