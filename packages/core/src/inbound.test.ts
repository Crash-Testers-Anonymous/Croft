import type { Database } from '@streamtool/db';
import type { EventParts, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterEach, expect, it, vi } from 'vitest';
import { handleChatFeatureEvent } from './chat-features.js';
import { createInboundHandler, finishStorage } from './inbound.js';
import * as chat from './repo/chat-features.js';
import * as repo from './repo.js';
import { StorageQueue } from './storage-queue.js';
import {
  _resetWriteBatcherForTests,
  bufferChatMessage,
  startWriteBatcher,
} from './write-batcher.js';

const db = {} as Database;
const line = (over: Partial<StreamEvent> = {}): StreamEvent => ({
  id: 'e',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: 'chat.message',
  source: { userId: 'u', username: 'u', displayName: 'U' },
  data: { text: 'hello' },
  ...over,
});
const row = {
  platform: 'twitch',
  sessionId: null,
  userId: 'u',
  username: 'u',
  displayName: null,
  content: 'last',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  _resetWriteBatcherForTests();
});

it('waits for the highlight list on shutdown', async () => {
  let stored = false;
  vi.spyOn(chat, 'recordChatMessage').mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    stored = true;
  });
  void handleChatFeatureEvent(db, {} as Redis, line());
  await finishStorage(new StorageQueue());
  expect(stored).toBe(true);
});

it('still flushes when the storage queue does not get done', async () => {
  const insert = vi.spyOn(repo, 'insertChatMessages').mockResolvedValue(undefined);
  clearInterval(startWriteBatcher(db));
  const storage = new StorageQueue();
  for (let i = 0; i < 100; i++) storage.add(() => new Promise(() => {})); // a stuck database
  bufferChatMessage(row);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const finished = finishStorage(storage, 100);
  await vi.advanceTimersByTimeAsync(99);
  expect(insert).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await finished;
  expect(insert).toHaveBeenCalledTimes(1);
  expect(storage.size).toBe(0);
});

it('counts late chat lines and says how many were not stored', async () => {
  vi.useFakeTimers();
  const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const store = vi.spyOn(chat, 'recordChatMessage').mockResolvedValue(undefined);
  vi.spyOn(chat, 'removedSince').mockResolvedValue(false);
  vi.spyOn(repo, 'loadEnabledEventActions').mockResolvedValue([]);
  const done = async () => 'done' as const;
  const parts: EventParts = { late: true, redelivered: true, safe: done, once: done };
  const handle = createInboundHandler({
    deps: { db, publisher: {} as Redis },
    twitchTools: { onEvent: async () => {} },
    effectsEngine: { receive: async () => {} },
    eventLimiter: { run: (fn: () => unknown) => fn(), pending: 0 } as never,
    storage: new StorageQueue(),
  });
  for (let i = 0; i < 3; i++) await handle(line(), parts);
  vi.advanceTimersByTime(60_000);
  const said = [...written.mock.calls, ...out.mock.calls].map(([text]) => String(text)).join('');
  expect(said).toContain('chat lines came late and were not stored');
  expect(said).toContain('"lines":3');
  expect(store).not.toHaveBeenCalled();
});
