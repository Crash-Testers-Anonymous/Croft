import type { StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { currentPeriodKey, extractUnits } from './tip-cup.js';

const RATES = {
  'twitch.cheer.bit': 0.01,
  'twitch.subscribe.tier.1000': 4.99,
  'donation.default': 1,
  'donation.currency.USD': 1,
  'donation.currency.EUR': 0.92,
};

function event(overrides: Partial<StreamEvent>): StreamEvent {
  return {
    id: 'x',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'cheer',
    source: { userId: '1', username: 'a', displayName: 'A' },
    data: {},
    ...overrides,
  };
}

describe('extractUnits', () => {
  it('converts twitch cheer bits at the configured rate', () => {
    expect(extractUnits(event({ type: 'cheer', data: { bits: 500 } }), RATES)).toBe(5);
  });

  it('returns null, not zero, for non-financial event types', () => {
    expect(extractUnits(event({ type: 'follow', data: {} }), RATES)).toBeNull();
  });

  it('normalizes superchat by currency instead of counting face value 1:1', () => {
    const usd = extractUnits(
      event({
        platform: 'youtube',
        type: 'superchat',
        data: { amountMicros: 5_000_000, currency: 'USD' },
      }),
      RATES,
    );
    const eur = extractUnits(
      event({
        platform: 'youtube',
        type: 'superchat',
        data: { amountMicros: 5_000_000, currency: 'EUR' },
      }),
      RATES,
    );
    expect(usd).toBe(5);
    // EUR 5 is worth more than USD 5 at 0.92 EUR/USD, so it should convert to a larger unit total.
    expect(eur).not.toBeNull();
    expect(eur as number).toBeGreaterThan(usd as number);
  });

  it('assumes a donation with no currency is already denominated in the configured unit', () => {
    expect(
      extractUnits(event({ platform: 'kofi', type: 'donation', data: { amount: 10 } }), RATES),
    ).toBe(10);
  });
});

describe('currentPeriodKey', () => {
  it('all-time is a fixed key regardless of clock or timezone', () => {
    expect(currentPeriodKey('all-time', 'UTC')).toBe('all-time');
    expect(currentPeriodKey('all-time', 'America/Los_Angeles')).toBe('all-time');
  });

  it('daily key follows the configured timezone, not UTC', () => {
    // 2026-01-01T02:00:00Z is still 2025-12-31 in America/Los_Angeles (UTC-8).
    const now = new Date('2026-01-01T02:00:00Z');
    expect(currentPeriodKey('daily', 'UTC', now)).toBe('daily:2026-01-01');
    expect(currentPeriodKey('daily', 'America/Los_Angeles', now)).toBe('daily:2025-12-31');
  });

  it('monthly key follows the configured timezone', () => {
    const now = new Date('2026-02-01T01:00:00Z');
    expect(currentPeriodKey('monthly', 'UTC', now)).toBe('monthly:2026-02');
    expect(currentPeriodKey('monthly', 'America/Los_Angeles', now)).toBe('monthly:2026-01');
  });
});
