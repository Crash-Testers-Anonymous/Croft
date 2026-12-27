import type { Database } from '@streamtool/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as repo from './repo.js';
import {
  _resetWriteBatcherForTests,
  bufferChatMessage,
  bufferEventLog,
  bufferViewerTouch,
  flushAll,
  startWriteBatcher,
} from './write-batcher.js';

const fakeDb = {} as Database;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  _resetWriteBatcherForTests();
});

describe('bufferChatMessage / flushAll', () => {
  it('does not write anything until flushed', () => {
    const insertSpy = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);

    bufferChatMessage({
      platform: 'twitch',
      sessionId: null,
      userId: 'u1',
      username: 'a',
      displayName: null,
      content: 'hi',
    });

    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('flushAll writes every buffered row in one call, stamping an explicit timestamp per row', async () => {
    const insertSpy = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    bufferChatMessage({
      platform: 'twitch',
      sessionId: 5,
      userId: 'u1',
      username: 'a',
      displayName: 'A',
      content: 'hi',
    });
    bufferChatMessage({
      platform: 'twitch',
      sessionId: 5,
      userId: 'u2',
      username: 'b',
      displayName: 'B',
      content: 'yo',
    });

    await flushAll();

    expect(insertSpy).toHaveBeenCalledTimes(1);
    const [db, rows] = insertSpy.mock.calls[0];
    expect(db).toBe(fakeDb);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ userId: 'u1', content: 'hi' });
    expect(rows[0].timestamp).toBeInstanceOf(Date);
    expect(rows[1]).toMatchObject({ userId: 'u2', content: 'yo' });
  });

  it('clears the buffer after a flush — a second flush with nothing new writes nothing', async () => {
    const insertSpy = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    bufferChatMessage({
      platform: 'twitch',
      sessionId: null,
      userId: 'u1',
      username: 'a',
      displayName: null,
      content: 'hi',
    });
    await flushAll();
    await flushAll();

    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it('does nothing (no throw) if flushed before startWriteBatcher has set a db', async () => {
    const insertSpy = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);

    bufferChatMessage({
      platform: 'twitch',
      sessionId: null,
      userId: 'u1',
      username: 'a',
      displayName: null,
      content: 'hi',
    });
    await expect(flushAll()).resolves.toBeUndefined();

    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('catches and logs a flush failure instead of throwing, so one bad batch does not crash the interval loop', async () => {
    vi.spyOn(repo, 'insertChatMessages').mockRejectedValue(new Error('db unavailable'));
    startWriteBatcher(fakeDb);
    bufferChatMessage({
      platform: 'twitch',
      sessionId: null,
      userId: 'u1',
      username: 'a',
      displayName: null,
      content: 'hi',
    });

    await expect(flushAll()).resolves.toBeUndefined();
  });
});

describe('a flush that fails', () => {
  const row = (content: string) => ({
    platform: 'twitch',
    sessionId: null,
    userId: 'u1',
    username: 'a',
    displayName: null,
    content,
  });
  const contents = (call: unknown[]) => (call[1] as { content: string }[]).map((r) => r.content);

  it('keeps the rows, in order, for the next one while the database is away', async () => {
    const insert = vi
      .spyOn(repo, 'insertChatMessages')
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
      .mockResolvedValue(undefined);
    vi.spyOn(repo, 'chatMessageExists').mockResolvedValue(false);
    startWriteBatcher(fakeDb);
    bufferChatMessage(row('one'));
    await flushAll();
    bufferChatMessage(row('two'));
    await flushAll();
    await flushAll();
    expect(insert.mock.calls.map(contents)).toEqual([['one'], ['one', 'two']]);
  });

  it('does not write a batch again that was stored although its answer was lost', async () => {
    const insert = vi
      .spyOn(repo, 'insertChatMessages')
      .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'))
      .mockResolvedValue(undefined);
    const exists = vi
      .spyOn(repo, 'chatMessageExists')
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED')) // still away: ask again later
      .mockResolvedValue(true);
    startWriteBatcher(fakeDb);
    bufferChatMessage(row('one'));
    await flushAll();
    bufferChatMessage(row('two'));
    await flushAll();
    expect(insert).toHaveBeenCalledTimes(1);
    await flushAll();
    expect(insert.mock.calls.map(contents)).toEqual([['one'], ['two']]);
    expect(exists).toHaveBeenCalledTimes(2);
  });

  it('drops only the row the database refuses', async () => {
    const stored: string[] = [];
    vi.spyOn(repo, 'insertChatMessages').mockImplementation(async (_db, rows) => {
      if (rows.some((r) => r.content === 'bad')) {
        throw Object.assign(new Error('Failed query'), { cause: { code: '22021' } });
      }
      stored.push(...rows.map((r) => r.content));
    });
    startWriteBatcher(fakeDb);
    for (const content of ['a', 'b', 'bad', 'c', 'd', 'e']) bufferChatMessage(row(content));
    await flushAll();
    expect(stored).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('bufferEventLog / flushAll', () => {
  it('flushAll writes every buffered row in one call, stamping an explicit createdAt per row', async () => {
    const insertSpy = vi.spyOn(repo, 'insertEventLogs').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    bufferEventLog({
      platform: 'twitch',
      type: 'cheer',
      sourceUserId: 'u1',
      sourceUsername: 'a',
      data: { bits: 100 },
    });

    await flushAll();

    expect(insertSpy).toHaveBeenCalledTimes(1);
    const [db, rows] = insertSpy.mock.calls[0];
    expect(db).toBe(fakeDb);
    expect(rows).toEqual([
      expect.objectContaining({
        platform: 'twitch',
        type: 'cheer',
        sourceUserId: 'u1',
        sourceUsername: 'a',
        data: { bits: 100 },
        createdAt: expect.any(Date),
      }),
    ]);
  });
});

describe('bufferViewerTouch / flushAll', () => {
  it('dedupes repeated touches for the same (platform, userId) within one flush window into one entry', async () => {
    const touchSpy = vi.spyOn(repo, 'touchActiveViewers').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    bufferViewerTouch('twitch', 'u1');
    bufferViewerTouch('twitch', 'u1');
    bufferViewerTouch('twitch', 'u1');
    bufferViewerTouch('twitch', 'u2');

    await flushAll();

    expect(touchSpy).toHaveBeenCalledTimes(1);
    const [db, touches] = touchSpy.mock.calls[0];
    expect(db).toBe(fakeDb);
    expect(touches).toHaveLength(2);
    expect(touches).toEqual(
      expect.arrayContaining([
        { platform: 'twitch', userId: 'u1' },
        { platform: 'twitch', userId: 'u2' },
      ]),
    );
  });

  it('keeps two different platforms with the same userId as separate entries', async () => {
    const touchSpy = vi.spyOn(repo, 'touchActiveViewers').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    bufferViewerTouch('twitch', 'shared-id');
    bufferViewerTouch('tiktok', 'shared-id');

    await flushAll();

    const [, touches] = touchSpy.mock.calls[0];
    expect(touches).toHaveLength(2);
  });
});

describe('startWriteBatcher — periodic flush', () => {
  it('flushes buffered rows automatically on the interval, without an explicit flushAll call', async () => {
    vi.useFakeTimers();
    const insertSpy = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    bufferChatMessage({
      platform: 'twitch',
      sessionId: null,
      userId: 'u1',
      username: 'a',
      displayName: null,
      content: 'hi',
    });
    expect(insertSpy).not.toHaveBeenCalled();

    // Default CORE_WRITE_BATCH_INTERVAL_MS is 500ms — advance past it.
    await vi.advanceTimersByTimeAsync(600);

    expect(insertSpy).toHaveBeenCalledTimes(1);
  });
});

describe('size-triggered early flush', () => {
  it('flushes automatically once a buffer reaches the default max size (200), without waiting for the interval', async () => {
    const insertSpy = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);
    startWriteBatcher(fakeDb);

    for (let i = 0; i < 200; i++) {
      bufferChatMessage({
        platform: 'twitch',
        sessionId: null,
        userId: `u${i}`,
        username: `u${i}`,
        displayName: null,
        content: 'hi',
      });
    }
    // The 200th push triggers a fire-and-forget flush — let its microtask/promise chain settle.
    await Promise.resolve();
    await Promise.resolve();

    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(insertSpy.mock.calls[0][1]).toHaveLength(200);
  });
});
