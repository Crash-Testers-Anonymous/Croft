import type { Database } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { getLiveSession, isLive, startChatSessionIfNew } from './stream-session.js';

const dbWith = (rows: { id: number; platform: string; startedAt: Date }[]) =>
  ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as unknown as Database;

const row = (id: number, platform: string, iso: string) => ({
  id,
  platform,
  startedAt: new Date(iso),
});

describe('live session', () => {
  it('is offline with no open rows', async () => {
    expect(await getLiveSession(dbWith([]))).toBeNull();
    expect(await isLive(dbWith([]))).toBe(false);
  });

  it('joins platforms and takes the earliest start', async () => {
    const db = dbWith([
      row(2, 'youtube', '2026-01-01T11:00:00Z'),
      row(1, 'twitch', '2026-01-01T10:00:00Z'),
    ]);
    expect(await getLiveSession(db)).toEqual({
      startedAt: new Date('2026-01-01T10:00:00Z'),
      platforms: ['youtube', 'twitch'],
      sessionIds: [2, 1],
    });
    expect(await isLive(db, 'twitch')).toBe(true);
    expect(await isLive(db, 'kick')).toBe(false);
  });

  it('forgets chatters only for a new broadcast', async () => {
    const del = vi.fn();
    const redis = { del } as unknown as Redis;
    const now = Date.parse('2026-01-02T12:00:00Z');
    const running = dbWith([row(1, 'twitch', '2026-01-02T11:00:00Z')]);
    const stale = dbWith([row(1, 'tiktok', '2026-01-01T01:00:00Z')]);

    expect(await startChatSessionIfNew(running, redis, now)).toBe(false);
    expect(del).not.toHaveBeenCalled();
    expect(await startChatSessionIfNew(stale, redis, now)).toBe(true);
    expect(await startChatSessionIfNew(dbWith([]), redis, now)).toBe(true);
    expect(del).toHaveBeenCalledTimes(2);
  });
});
