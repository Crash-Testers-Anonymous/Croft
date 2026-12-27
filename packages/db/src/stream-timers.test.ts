import { describe, expect, it } from 'vitest';
import {
  applySubathon,
  applySupport,
  IDLE_CLOCK,
  parseDuration,
  SUBATHON_DEFAULTS,
  type SubathonClock,
  subathonSnapshot,
} from './stream-timers.js';

const T0 = Date.parse('2026-01-01T12:00:00Z');
const MIN = 60_000;
const rules = { ...SUBATHON_DEFAULTS, maxHours: 2 };
const started = () =>
  applySubathon(IDLE_CLOCK, { command: 'start', ms: 10 * MIN }, rules, T0).clock;
const left = (clock: SubathonClock, now: number) => subathonSnapshot(clock, now).remainingMs;

describe('subathon clock', () => {
  it('starts from the configured time and keeps an end time', () => {
    const { clock } = applySubathon(IDLE_CLOCK, { command: 'start' }, rules, T0);
    expect(clock.endsAt?.getTime()).toBe(T0 + 60 * MIN);
    expect(applySubathon(clock, { command: 'start' }, rules, T0).error).toBeDefined();
  });

  it('keeps the remaining time across a pause, and adds to it while paused', () => {
    const paused = applySubathon(started(), { command: 'pause' }, rules, T0 + 4 * MIN).clock;
    expect(left(paused, T0 + 100 * MIN)).toBe(6 * MIN);
    const more = applySubathon(paused, { command: 'add', ms: MIN }, rules, T0 + 5 * MIN).clock;
    const resumed = applySubathon(more, { command: 'resume' }, rules, T0 + 200 * MIN).clock;
    expect(resumed.endsAt?.getTime()).toBe(T0 + 207 * MIN);
  });

  it('caps the whole length, including what has already run', () => {
    const full = applySubathon(started(), { command: 'add', ms: 999 * MIN }, rules, T0);
    expect(full.addedMs).toBe(110 * MIN);
    expect(applySubathon(full.clock, { command: 'add', ms: MIN }, rules, T0).error).toMatch(/max/);
    expect(applySubathon(IDLE_CLOCK, { command: 'start', ms: 999 * MIN }, rules, T0).clock).toEqual(
      expect.objectContaining({ grantedMs: 120 * MIN }),
    );
  });

  it('takes time away no further than zero', () => {
    const result = applySubathon(started(), { command: 'add', ms: -99 * MIN }, rules, T0 + MIN);
    expect(result.addedMs).toBe(-9 * MIN);
  });

  it('does not revive an ended clock, but counts support that happened in time', () => {
    const late = T0 + 30 * MIN;
    expect(subathonSnapshot(started(), late).status).toBe('finished');
    expect(applySubathon(started(), { command: 'add', ms: MIN }, rules, late).error).toBeDefined();
    expect(applySupport(started(), 60, rules, late).addedMs).toBe(0);
    // happened at minute 9, processed after a restart at minute 30
    expect(applySupport(started(), 60, rules, T0 + 9 * MIN).addedMs).toBe(MIN);
  });

  it('ignores support from before the start and while idle', () => {
    expect(applySupport(started(), 60, rules, T0 - 1).addedMs).toBe(0);
    expect(applySupport(IDLE_CLOCK, 60, rules, T0).addedMs).toBe(0);
  });
});

describe('parseDuration', () => {
  it.each([
    ['5', 5 * MIN],
    ['90s', 90_000],
    ['1h30m', 90 * MIN],
    ['10min', 10 * MIN],
    ['2:30', 150_000],
    ['1:00:00', 60 * MIN],
    ['-5m', -5 * MIN],
    ['+2m', 2 * MIN],
  ])('%s', (text, ms) => expect(parseDuration(text)).toBe(ms));

  it.each(['', 'soon', 'm', '5x', '1e9', '999999999'])('refuses %j', (text) =>
    expect(parseDuration(text)).toBeNull(),
  );
});
