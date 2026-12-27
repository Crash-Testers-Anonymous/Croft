import { SUBATHON_DEFAULTS } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { subathonSeconds, toSupport } from './support.js';

const rates = { 'donation.currency.USD': 1, 'donation.currency.EUR': 0.5, 'donation.default': 1 };
const event = (type: string, platform: string, data: Record<string, unknown> = {}) =>
  ({
    id: 'e',
    timestamp: '2026-01-01T00:00:00Z',
    type,
    platform,
    source: { userId: '1', username: 'a', displayName: 'A' },
    data,
  }) as StreamEvent;
const of = (type: string, platform: string, data?: Record<string, unknown>) =>
  toSupport(event(type, platform, data), rates);

describe('toSupport', () => {
  it('counts a gift once on every platform', () => {
    // Twitch: the gift carries the total, the recipients' own events are skipped
    expect(of('subscribe.gift', 'twitch', { total: 5, tier: '1000' })?.quantity).toBe(5);
    expect(of('subscribe', 'twitch', { isGift: true })).toBeNull();
    // YouTube: 'gift' carries the total, then one subscribe.gift per recipient
    expect(of('gift', 'youtube', { giftCount: 10 })).toMatchObject({
      kind: 'gift_sub',
      quantity: 10,
    });
    expect(of('subscribe.gift', 'youtube')).toBeNull();
    expect(of('subscribe.gift', 'kick', { count: 3 })?.quantity).toBe(3);
  });

  it('counts resubs, and only new Patreon pledges', () => {
    expect(of('subscribe.milestone', 'twitch')?.kind).toBe('sub');
    expect(of('subscribe', 'patreon', { event: 'members:pledge:create' })?.kind).toBe('sub');
    expect(of('subscribe', 'patreon', { event: 'members:pledge:update' })).toBeNull();
  });

  it('turns money into the configured unit', () => {
    expect(of('donation', 'kofi', { amount: 5, currency: 'EUR' })).toMatchObject({
      kind: 'tip',
      money: 10,
    });
    expect(of('superchat', 'youtube', { amountMicros: 4_000_000, currency: 'USD' })?.money).toBe(4);
    expect(of('gift', 'throne', { amount: 20 })?.money).toBe(20);
    expect(of('donation', 'kofi', { amount: -5 })).toBeNull();
    expect(of('donation', 'kofi', { amount: 'lots' })).toBeNull();
  });

  it('reads bits, coins and raids, and ignores the rest', () => {
    expect(of('cheer', 'twitch', { bits: 250 })?.quantity).toBe(250);
    expect(of('gift', 'tiktok', { diamondCount: 10, repeatCount: 3 })).toMatchObject({
      kind: 'coins',
      quantity: 30,
    });
    expect(of('raid', 'twitch', { viewers: 40 })?.quantity).toBe(40);
    expect(of('chat.message', 'twitch')).toBeNull();
    expect(of('cheer', 'twitch', { bits: 0 })).toBeNull();
  });
});

describe('subathonSeconds', () => {
  const rules = SUBATHON_DEFAULTS;
  const seconds = (type: string, platform: string, data?: Record<string, unknown>) => {
    const support = of(type, platform, data);
    return support ? subathonSeconds(support, rules) : 0;
  };

  it('applies the amount of each source', () => {
    expect(seconds('subscribe', 'twitch', { tier: '1000' })).toBe(rules.secondsSub);
    expect(seconds('subscribe', 'twitch', { tier: '3000' })).toBe(rules.secondsSubTier3);
    expect(seconds('subscribe.gift', 'twitch', { total: 5 })).toBe(5 * rules.secondsGiftSub);
    expect(seconds('cheer', 'twitch', { bits: 250 })).toBe(150);
    expect(seconds('donation', 'kofi', { amount: 2 })).toBe(2 * rules.secondsPerTip);
    expect(seconds('follow', 'twitch')).toBe(0);
    expect(seconds('raid', 'twitch', { viewers: 99 })).toBe(0);
  });
});
