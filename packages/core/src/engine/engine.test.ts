import { STARTER_COMMANDS } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import {
  flattenSteps,
  isQuietAction,
  MAX_ACTION_CHAIN_DEPTH,
  POINT_MOVING_STEPS,
  parseBranches,
  pickBranch,
  refuseCall,
} from './flow.js';
import { REDACTED, redact } from './redact.js';
import { GATED_TIMER_SPACING_MS, selectTimers, type TimerGate } from './timers.js';

describe('random branches', () => {
  const branches = parseBranches([
    { weight: 1, steps: [{ stepType: 'a' }] },
    { weight: 0, steps: [] },
    { weight: 3, steps: [{ stepType: 'b' }, { nope: true }] },
  ]);

  it('picks by weight and never picks a zero weight', () => {
    expect(pickBranch(branches, 0)).toBe(0);
    expect(pickBranch(branches, 0.249)).toBe(0);
    expect(pickBranch(branches, 0.25)).toBe(2);
    expect(pickBranch(branches, 0.9999999)).toBe(2);
  });

  it('returns -1 when nothing can be picked', () => {
    expect(pickBranch([], 0.5)).toBe(-1);
    expect(pickBranch(parseBranches([{ weight: -2 }, { weight: 'x' }]), 0.5)).toBe(-1);
  });

  it('flattens nested steps', () => {
    const nested = flattenSteps([
      { stepType: 'random', params: { branches: [{ steps: [{ stepType: 'points.give' }] }] } },
    ]);
    expect(nested.map((s) => s.stepType)).toEqual(['random', 'points.give']);
  });
});

describe('action calls', () => {
  it('refuses a loop and a too-deep chain', () => {
    expect(refuseCall([1], 0, 1)).toMatch(/loop/);
    expect(refuseCall([1, 2], 1, 1)).toMatch(/loop/);
    expect(refuseCall([1], MAX_ACTION_CHAIN_DEPTH, 2)).toMatch(/deep/);
    expect(refuseCall([1], MAX_ACTION_CHAIN_DEPTH - 1, 2)).toBeNull();
  });

  it('calls an action quiet only when every step is a guard', () => {
    expect(isQuietAction([{ stepType: 'automod.check' }])).toBe(true);
    expect(isQuietAction([{ stepType: 'automod.check' }, { stepType: 'chat.send' }])).toBe(false);
    expect(isQuietAction([])).toBe(false);
    // Runs on every chat line while stream avatars exist.
    expect(isQuietAction([{ stepType: 'avatar.seen' }])).toBe(true);
  });

  it('knows every game step that takes or pays points', () => {
    const free = /^(avatar\.(?!outfit)|catch\.pokedex|game\.cancel|\w+\.start$|moment\.)/;
    const games =
      /^(game\.effect$|(avatar|catch|drop|wheel|boss|heist|slots|fishing|word|trivia|emote|pokemon|guess)\.)/;
    const steps = Object.values(STARTER_COMMANDS).map((c) => c.stepType);
    const missing = steps.filter(
      (s) => games.test(s) && !free.test(s) && !POINT_MOVING_STEPS.has(s),
    );
    expect(missing).toEqual([]);
  });
});

describe('redact', () => {
  it('hides secrets by name and by shape', () => {
    const out = redact({
      password: 'hunter2',
      key: 'live_123',
      keyword: 'discord',
      nested: { streamKey: 'abc', Authorization: 'x' },
      url: 'https://discord.com/api/webhooks/1/abc',
      note: 'send Bearer abcdefghijkl now',
      feed: 'https://user:pw@example.com/x?token=zzz&a=1',
    });
    expect(out).toEqual({
      password: REDACTED,
      key: REDACTED,
      keyword: 'discord',
      nested: { streamKey: REDACTED, Authorization: REDACTED },
      url: REDACTED,
      note: `send ${REDACTED} now`,
      feed: `https:${REDACTED}example.com/x?token=${REDACTED}&a=1`,
    });
  });

  it('bounds long strings', () => {
    expect((redact('x'.repeat(5000)) as string).length).toBe(1001);
  });
});

describe('selectTimers', () => {
  const now = 10_000_000;
  const ago = (ms: number) => new Date(now - ms);
  const timer = (actionId: number, lastAgo: number, intervalMs = 60_000) => ({
    actionId,
    intervalMs,
    lastRunAt: ago(lastAgo),
  });
  const gate = (over: Partial<TimerGate> = {}): TimerGate => ({
    onlyWhenLive: false,
    minChatLines: 0,
    chatLines: 0,
    ...over,
  });
  const ids = (list: { actionId: number }[]) => list.map((t) => t.actionId);

  it('leaves ungated timers alone', () => {
    expect(
      ids(selectTimers([timer(1, 90_000), timer(2, 90_000)], new Map(), null, null, now)),
    ).toEqual([1, 2]);
  });

  it('holds a live-only timer while offline and for one interval after going live', () => {
    const gates = new Map([[1, gate({ onlyWhenLive: true })]]);
    const due = [timer(1, 3_600_000)];
    expect(selectTimers(due, gates, null, null, now)).toEqual([]);
    expect(selectTimers(due, gates, ago(30_000), null, now)).toEqual([]);
    expect(ids(selectTimers(due, gates, ago(60_000), null, now))).toEqual([1]);
  });

  it('waits for chat lines', () => {
    const due = [timer(1, 3_600_000)];
    const waiting = new Map([[1, gate({ minChatLines: 5, chatLines: 4 })]]);
    expect(selectTimers(due, waiting, null, null, now)).toEqual([]);
    const ready = new Map([[1, gate({ minChatLines: 5, chatLines: 5 })]]);
    expect(ids(selectTimers(due, ready, null, null, now))).toEqual([1]);
  });

  it('never bursts: one gated timer at a time, longest waiting first, spaced out', () => {
    const gates = new Map([1, 2, 3].map((id) => [id, gate({ minChatLines: 1, chatLines: 9 })]));
    const due = [timer(1, 100_000), timer(2, 900_000), timer(3, 500_000)];
    expect(ids(selectTimers(due, gates, null, null, now))).toEqual([2]);
    expect(selectTimers(due, gates, null, ago(GATED_TIMER_SPACING_MS - 1), now)).toEqual([]);
    expect(ids(selectTimers(due, gates, null, ago(GATED_TIMER_SPACING_MS), now))).toEqual([2]);
  });
});
