/** PR 61 review findings, with event shapes as the connectors publish them. */
import { readdirSync, readFileSync } from 'node:fs';
import { applySubathon, applySupport, IDLE_CLOCK, SUBATHON_DEFAULTS } from '@streamtool/db';
import { publicName, type StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { toScreenEvent } from './screen-filter.js';
import { subathonPush } from './stream-info-routes.js';
import { subathonSeconds, supportKey, toSupport } from './support.js';
import { hideUntil } from './support-upkeep.js';
import { parseKinds } from './supporters.js';
import { DEFAULT_RATES, extractUnits, unratedCurrency } from './tip-cup.js';

const event = (
  type: string,
  platform: string,
  data: Record<string, unknown> = {},
  id: string = crypto.randomUUID(),
) =>
  ({
    id,
    timestamp: '2026-01-01T00:00:00.000Z',
    type,
    platform,
    source: { userId: 'UC1', username: 'ada', displayName: 'Ada' },
    data,
  }) as StreamEvent;

describe('dedup key', () => {
  it.each([
    ['youtube', 'superchat', { amountMicros: 5_000_000, currency: 'USD', messageId: 'LCC.abc' }],
    ['twitch', 'subscribe', { tier: '1000', isGift: false, eventId: 'befa7b53' }],
    ['kick', 'subscribe', { months: 1, messageId: '01J9ZK' }],
    ['tiktok', 'gift', { diamondCount: 1, repeatCount: 1, messageId: '7401' }],
    ['kofi', 'donation', { amount: 5, currency: 'USD', messageId: '3a1c' }],
    ['streamelements', 'donation', { amount: 5, currency: 'USD', messageId: '65f0' }],
    ['paypal', 'donation', { amount: 5, currency: 'USD', txnId: '8XY' }],
    ['donordrive', 'donation', { amount: 5, donationId: 'D1' }],
  ])('%s %s keeps its key when published again', (platform, type, data) => {
    expect(supportKey(event(type, platform, data))).toBe(supportKey(event(type, platform, data)));
  });

  it('falls back to the published id where the platform gives none', () => {
    expect(supportKey(event('follow', 'tiktok', {}, 'x-1'))).toBe('x-1');
  });
});

describe('currencies', () => {
  const superchat = (currency: string) =>
    event('superchat', 'youtube', { amountMicros: 100_000_000, currency });

  it('has a default rate for common superchat currencies', () => {
    for (const code of ['CHF', 'BRL', 'INR', 'KRW', 'MXN', 'PHP', 'TWD', 'HKD']) {
      expect(unratedCurrency(code, DEFAULT_RATES)).toBeNull();
    }
    expect(extractUnits(superchat('BRL'), DEFAULT_RATES)).toBeCloseTo(100 / 5.4);
  });

  it('never counts an unknown currency 1:1', () => {
    expect(extractUnits(superchat('XYZ'), DEFAULT_RATES)).toBe(0);
    const support = toSupport(superchat('XYZ'), DEFAULT_RATES);
    expect(support).toMatchObject({ money: 0, unratedCurrency: 'XYZ' });
    expect(subathonSeconds(support!, SUBATHON_DEFAULTS)).toBe(0);
  });
});

describe('subathon clock', () => {
  const start = (maxHours: number) =>
    applySubathon(
      IDLE_CLOCK,
      { command: 'start', ms: 1000.7 },
      { ...SUBATHON_DEFAULTS, maxHours },
      0,
    ).clock;

  it('adds up 1-coin TikTok gifts into whole seconds', () => {
    const rules = { ...SUBATHON_DEFAULTS, secondsPer100Coins: 30 };
    const gift = toSupport(event('gift', 'tiktok', { diamondCount: 1, repeatCount: 1 }), {})!;
    const seconds = subathonSeconds(gift, rules);
    expect(seconds).toBeCloseTo(0.3);
    let clock = start(1);
    let added = 0;
    for (let i = 0; i < 10; i++) {
      const result = applySupport(clock, seconds, rules, 0);
      clock = result.clock;
      added += result.addedMs;
    }
    expect(added).toBe(3000);
    expect(clock.carryMs).toBeCloseTo(0, 3);
  });

  it('stores whole milliseconds', () => {
    const clock = start(0.000_333_333_3);
    expect(Number.isInteger(clock.grantedMs)).toBe(true);
    const more = applySubathon(
      clock,
      { command: 'add', ms: 10_000.4 },
      { ...SUBATHON_DEFAULTS, maxHours: 0.000_333_333_3 },
      0,
    ).clock;
    expect(more.grantedMs).toBe(1200);
    expect(Number.isInteger(more.endsAt!.getTime())).toBe(true);
  });

  it('tells the overlay the time a dashboard change added', () => {
    const snapshot = { status: 'running' as const, endsAt: null, remainingMs: 1, serverNow: '' };
    expect(subathonPush(snapshot, 300_000).added).toEqual({
      seconds: 300,
      name: '',
      kind: 'manual',
    });
    expect(subathonPush(snapshot, 0).added).toBeUndefined();
  });
});

describe('moderation', () => {
  it('passes a deleted YouTube message on to the screens by id', () => {
    const gone = toScreenEvent(event('message.delete', 'youtube', { deletedMessageId: 'LCC.abc' }));
    expect(gone?.data.messageId).toBe('LCC.abc');
  });

  it('reads how long a timeout lasts on each platform', () => {
    const at = Date.parse('2026-01-01T00:00:00.000Z');
    expect(hideUntil(event('timeout', 'twitch', { durationSeconds: 600 }))?.getTime()).toBe(
      at + 600_000,
    );
    expect(
      hideUntil(
        event('ban', 'youtube', { banType: 'temporary', banDurationSeconds: 300 }),
      )?.getTime(),
    ).toBe(at + 300_000);
    expect(
      hideUntil(event('timeout', 'twitch', { endsAt: '2026-01-01T01:00:00.000Z' }))?.getTime(),
    ).toBe(at + 3_600_000);
    expect(hideUntil(event('ban', 'youtube', { banType: 'permanent' }))).toBeNull();
    expect(hideUntil(event('ban', 'twitch', { endsAt: null, isPermanent: true }))).toBeNull();
  });
});

it('filters the event list on the server by the chosen kinds', () => {
  expect(parseKinds('tip,superchat,nonsense')).toEqual(['superchat', 'tip']);
  expect(parseKinds(undefined)).toBeUndefined();
});

it('cuts a stored PayPal name to the first name', () => {
  expect(publicName('paypal', 'Ada Example Person')).toBe('Ada');
  expect(publicName('twitch', 'ada_example')).toBe('ada_example');
});

it('seeds !subathon and !countdown switched off', () => {
  const dir = new URL('../../db/drizzle/', import.meta.url);
  const sql = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(new URL(f, dir), 'utf8'))
    .join('\n');
  expect(sql).toContain("VALUES ('!subathon', false)");
  expect(sql).toContain("VALUES ('!countdown', false)");
});
