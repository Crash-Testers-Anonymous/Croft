import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamEvent } from '@streamtool/shared';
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

test('extractUnits: twitch cheer converts bits at the configured rate', () => {
  assert.equal(extractUnits(event({ type: 'cheer', data: { bits: 500 } }), RATES), 5);
});

test('extractUnits: non-financial event types return null, not zero', () => {
  assert.equal(extractUnits(event({ type: 'follow', data: {} }), RATES), null);
});

test('extractUnits: superchat normalizes by currency instead of counting face value 1:1', () => {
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
  assert.equal(usd, 5);
  // EUR 5 is worth more than USD 5 at 0.92 EUR/USD, so it should convert to a larger unit total
  assert.ok(eur !== null && eur > usd!);
});

test('extractUnits: donation without a currency is assumed already denominated in the configured unit', () => {
  assert.equal(
    extractUnits(event({ platform: 'kofi', type: 'donation', data: { amount: 10 } }), RATES),
    10,
  );
});

test('currentPeriodKey: all-time is a fixed key regardless of clock or timezone', () => {
  assert.equal(currentPeriodKey('all-time', 'UTC'), 'all-time');
  assert.equal(currentPeriodKey('all-time', 'America/Los_Angeles'), 'all-time');
});

test('currentPeriodKey: daily key follows the configured timezone, not UTC', () => {
  // 2026-01-01T02:00:00Z is still 2025-12-31 in America/Los_Angeles (UTC-8)
  const now = new Date('2026-01-01T02:00:00Z');
  assert.equal(currentPeriodKey('daily', 'UTC', now), 'daily:2026-01-01');
  assert.equal(currentPeriodKey('daily', 'America/Los_Angeles', now), 'daily:2025-12-31');
});

test('currentPeriodKey: monthly key follows the configured timezone', () => {
  const now = new Date('2026-02-01T01:00:00Z');
  assert.equal(currentPeriodKey('monthly', 'UTC', now), 'monthly:2026-02');
  assert.equal(currentPeriodKey('monthly', 'America/Los_Angeles', now), 'monthly:2026-01');
});
