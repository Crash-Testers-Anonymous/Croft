import type { StreamEvent } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import {
  EXPIRE_MS,
  GRACE_MS,
  isRepeat,
  nextAction,
  type QueueRow,
  REPEAT_MS,
  requestFor,
} from './shoutout-rules.js';

const event = (type: string, username = 'Pal') =>
  ({
    type,
    platform: 'twitch',
    source: { userId: '1', username, displayName: username },
    data: {},
  }) as unknown as StreamEvent;

const NOW = 1_000_000_000;
const row = (id: number, status: string, ageMs = 0, login = `c${id}`): QueueRow => ({
  id,
  login,
  status,
  createdAt: new Date(NOW - ageMs),
  startedAt: status === 'playing' ? new Date(NOW - ageMs) : null,
});

describe('requestFor', () => {
  it('does nothing by default', () => {
    expect(requestFor(event('raid'), { raiders: false, friends: [] })).toBeNull();
    expect(requestFor(event('chat.first_message'), {})).toBeNull();
  });

  it('asks for raiders and for listed friends only', () => {
    expect(requestFor(event('raid'), { raiders: true })?.reason).toBe('raid');
    const settings = { friends: ['@pal'] };
    expect(requestFor(event('chat.first_message'), settings)?.reason).toBe('friend');
    expect(requestFor(event('chat.first_message', 'other'), settings)).toBeNull();
    expect(requestFor(event('chat.message'), settings)).toBeNull();
  });
});

describe('isRepeat', () => {
  const ask = (reason: 'manual' | 'raid') => ({
    platform: 'twitch',
    login: 'Pal',
    displayName: 'Pal',
    reason,
  });

  it('never queues one channel twice at once', () => {
    expect(isRepeat([row(1, 'queued', 0, 'pal')], ask('manual'), NOW)).toBe(true);
    expect(isRepeat([row(1, 'playing', 0, 'pal')], ask('raid'), NOW)).toBe(true);
  });

  it('holds automatic repeats for ten minutes, lets a mod ask again', () => {
    const done = [row(1, 'done', REPEAT_MS - 1, 'pal')];
    expect(isRepeat(done, ask('raid'), NOW)).toBe(true);
    expect(isRepeat(done, ask('manual'), NOW)).toBe(false);
    expect(isRepeat([row(1, 'done', REPEAT_MS, 'pal')], ask('raid'), NOW)).toBe(false);
  });
});

describe('nextAction', () => {
  it('starts the oldest only when nothing is playing and the overlay is open', () => {
    const rows = [row(1, 'queued'), row(2, 'queued')];
    expect(nextAction(rows, NOW, 30, true)).toEqual({ finish: [], start: 1 });
    expect(nextAction(rows, NOW, 30, false).start).toBeNull();
    expect(nextAction([row(1, 'playing'), row(2, 'queued')], NOW, 30, true).start).toBeNull();
  });

  it('writes off an overdue card and moves on', () => {
    const overdue = row(1, 'playing', 30_000 + GRACE_MS + 1);
    expect(nextAction([overdue, row(2, 'queued')], NOW, 30, true)).toEqual({
      finish: [1],
      start: 2,
    });
  });

  it('drops requests that waited too long', () => {
    expect(nextAction([row(1, 'queued', EXPIRE_MS + 1)], NOW, 30, true)).toEqual({
      finish: [1],
      start: null,
    });
  });
});
