import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { _resetSessionCacheForTests, logInboundEvent } from './logging.js';
import * as repo from './repo.js';
import * as batcher from './write-batcher.js';

function makeEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: 'u1', username: 'user1', displayName: 'User1' },
    data: { text: 'hello world' },
    ...overrides,
  };
}

const fakeDb = {} as Database;

function mockSettings(
  overrides: Partial<{
    chatLoggingEnabled: boolean;
    eventLoggingEnabled: boolean;
    retentionDays: number | undefined;
  }> = {},
) {
  return vi.spyOn(repo, 'getLoggingSettings').mockResolvedValue({
    chatLoggingEnabled: false,
    eventLoggingEnabled: false,
    retentionDays: undefined,
    ...overrides,
  });
}

describe('logInboundEvent — chat message writer (opt-in)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    _resetSessionCacheForTests();
    batcher._resetWriteBatcherForTests();
  });

  it('does NOT write a chat message when chatLoggingEnabled is false', async () => {
    mockSettings({ chatLoggingEnabled: false });
    const bufferSpy = vi.spyOn(batcher, 'bufferChatMessage');
    vi.spyOn(repo, 'getOpenSessionId').mockResolvedValue(null);

    await logInboundEvent(makeEvent({ type: 'chat.message' }), fakeDb);

    expect(bufferSpy).not.toHaveBeenCalled();
  });

  it('buffers a chat message (H3: batched, not a direct per-message INSERT) when chatLoggingEnabled is true', async () => {
    mockSettings({ chatLoggingEnabled: true });
    const bufferSpy = vi.spyOn(batcher, 'bufferChatMessage');
    vi.spyOn(repo, 'getOpenSessionId').mockResolvedValue(42);

    await logInboundEvent(makeEvent({ type: 'chat.message', data: { text: 'hi there' } }), fakeDb);

    expect(bufferSpy).toHaveBeenCalledWith({
      platform: 'twitch',
      sessionId: 42,
      userId: 'u1',
      username: 'user1',
      displayName: 'User1',
      content: 'hi there',
    });
  });

  it('also buffers chat.command when enabled, extracting content from the right data field', async () => {
    mockSettings({ chatLoggingEnabled: true });
    const bufferSpy = vi.spyOn(batcher, 'bufferChatMessage');
    vi.spyOn(repo, 'getOpenSessionId').mockResolvedValue(null);

    await logInboundEvent(
      makeEvent({ type: 'chat.command', data: { rawText: '!hello', command: 'hello' } }),
      fakeDb,
    );

    expect(bufferSpy).toHaveBeenCalledWith(
      expect.objectContaining({ content: '!hello', sessionId: null }),
    );
  });

  it('never buffers an events-table row for chat.message/chat.command, even with eventLoggingEnabled', async () => {
    mockSettings({ chatLoggingEnabled: false, eventLoggingEnabled: true });
    const bufferEventSpy = vi.spyOn(batcher, 'bufferEventLog');

    await logInboundEvent(makeEvent({ type: 'chat.message' }), fakeDb);

    expect(bufferEventSpy).not.toHaveBeenCalled();
  });

  it('does not throw, and logs an error, if resolving the open session id fails', async () => {
    mockSettings({ chatLoggingEnabled: true });
    vi.spyOn(repo, 'getOpenSessionId').mockRejectedValue(new Error('db unavailable'));
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await expect(
      logInboundEvent(makeEvent({ type: 'chat.message' }), fakeDb),
    ).resolves.toBeUndefined();
    expect(stderrSpy).toHaveBeenCalled();
  });
});

describe('logInboundEvent — event writer (opt-in)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    _resetSessionCacheForTests();
    batcher._resetWriteBatcherForTests();
  });

  it('does NOT write to events when eventLoggingEnabled is false', async () => {
    mockSettings({ eventLoggingEnabled: false });
    const bufferSpy = vi.spyOn(batcher, 'bufferEventLog');

    await logInboundEvent(
      makeEvent({
        type: 'subscribe',
        source: { userId: 'u2', username: 'subscriber1', displayName: 'Subscriber1' },
        data: { tier: '1000' },
      }),
      fakeDb,
    );

    expect(bufferSpy).not.toHaveBeenCalled();
  });

  it('buffers a loggable event type to events when eventLoggingEnabled is true', async () => {
    mockSettings({ eventLoggingEnabled: true });
    const bufferSpy = vi.spyOn(batcher, 'bufferEventLog');

    await logInboundEvent(
      makeEvent({
        type: 'cheer',
        platform: 'twitch',
        source: { userId: 'u3', username: 'cheerer', displayName: 'Cheerer' },
        data: { bits: 500 },
      }),
      fakeDb,
    );

    expect(bufferSpy).toHaveBeenCalledWith({
      platform: 'twitch',
      type: 'cheer',
      sourceUserId: 'u3',
      sourceUsername: 'cheerer',
      data: { bits: 500 },
    });
  });

  it('does not write high-frequency/non-loggable event types even when eventLoggingEnabled is true', async () => {
    mockSettings({ eventLoggingEnabled: true });
    const bufferSpy = vi.spyOn(batcher, 'bufferEventLog');
    vi.spyOn(repo, 'bumpSessionPeakViewers').mockResolvedValue(undefined);

    await logInboundEvent(makeEvent({ type: 'viewer.count', data: { viewerCount: 12 } }), fakeDb);
    await logInboundEvent(makeEvent({ type: 'watchtime.tick', data: {} }), fakeDb);

    expect(bufferSpy).not.toHaveBeenCalled();
  });
});

describe('logInboundEvent — stream session lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    _resetSessionCacheForTests();
    batcher._resetWriteBatcherForTests();
  });

  it('opens a stream session on stream.online regardless of the logging opt-in', async () => {
    mockSettings({ chatLoggingEnabled: false, eventLoggingEnabled: false });
    const startSpy = vi.spyOn(repo, 'startStreamSession').mockResolvedValue(7);

    await logInboundEvent(makeEvent({ type: 'stream.online', platform: 'twitch' }), fakeDb);

    expect(startSpy).toHaveBeenCalledWith(fakeDb, 'twitch', expect.any(Date));
  });

  it('closes the open stream session on stream.offline', async () => {
    mockSettings();
    const endSpy = vi.spyOn(repo, 'endStreamSession').mockResolvedValue(undefined);

    await logInboundEvent(makeEvent({ type: 'stream.offline', platform: 'twitch' }), fakeDb);

    expect(endSpy).toHaveBeenCalledWith(fakeDb, 'twitch', expect.any(Date));
  });

  it('bumps peak viewers on viewer.count without hitting getOpenSessionId', async () => {
    mockSettings();
    const bumpSpy = vi.spyOn(repo, 'bumpSessionPeakViewers').mockResolvedValue(undefined);
    const getOpenSpy = vi.spyOn(repo, 'getOpenSessionId').mockResolvedValue(1);

    await logInboundEvent(
      makeEvent({ type: 'viewer.count', platform: 'tiktok', data: { viewerCount: 99 } }),
      fakeDb,
    );

    expect(bumpSpy).toHaveBeenCalledWith(fakeDb, 'tiktok', 99);
    expect(getOpenSpy).not.toHaveBeenCalled();
  });

  it('caches the just-opened session id so a same-platform chat message does not re-query it', async () => {
    mockSettings({ chatLoggingEnabled: true });
    vi.spyOn(repo, 'startStreamSession').mockResolvedValue(55);
    const getOpenSpy = vi.spyOn(repo, 'getOpenSessionId').mockResolvedValue(null);
    const bufferSpy = vi.spyOn(batcher, 'bufferChatMessage');

    await logInboundEvent(makeEvent({ type: 'stream.online', platform: 'twitch' }), fakeDb);
    await logInboundEvent(
      makeEvent({ type: 'chat.message', platform: 'twitch', data: { text: 'hey' } }),
      fakeDb,
    );

    expect(getOpenSpy).not.toHaveBeenCalled();
    expect(bufferSpy).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 55 }));
  });
});

describe('logInboundEvent — active-viewer presence (watch-time loyalty)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    _resetSessionCacheForTests();
    batcher._resetWriteBatcherForTests();
  });

  it('upserts an active viewer on viewer.join, regardless of the logging opt-in', async () => {
    mockSettings({ chatLoggingEnabled: false, eventLoggingEnabled: false });
    const upsertSpy = vi.spyOn(repo, 'upsertActiveViewer').mockResolvedValue(undefined);

    await logInboundEvent(
      makeEvent({
        type: 'viewer.join',
        platform: 'tiktok',
        source: { userId: 'u9', username: 'newviewer', displayName: 'NewViewer' },
      }),
      fakeDb,
    );

    expect(upsertSpy).toHaveBeenCalledWith(fakeDb, 'tiktok', 'u9', 'newviewer');
  });

  it('removes an active viewer on viewer.leave', async () => {
    mockSettings();
    const removeSpy = vi.spyOn(repo, 'removeActiveViewer').mockResolvedValue(undefined);

    await logInboundEvent(
      makeEvent({
        type: 'viewer.leave',
        platform: 'twitch',
        source: { userId: 'u9', username: 'leaver', displayName: 'Leaver' },
      }),
      fakeDb,
    );

    expect(removeSpy).toHaveBeenCalledWith(fakeDb, 'twitch', 'u9', undefined);
  });

  it('buffers a presence touch on a chat message — this is what keeps a TikTok viewer (no viewer.leave on that platform) from going stale while they are still around', async () => {
    mockSettings({ chatLoggingEnabled: true });
    vi.spyOn(repo, 'getOpenSessionId').mockResolvedValue(null);
    const touchSpy = vi.spyOn(batcher, 'bufferViewerTouch');

    await logInboundEvent(
      makeEvent({
        type: 'chat.message',
        platform: 'tiktok',
        source: { userId: 'u9', username: 'lurker', displayName: 'Lurker' },
      }),
      fakeDb,
    );

    expect(touchSpy).toHaveBeenCalledWith('tiktok', 'u9');
  });

  it('also buffers a touch on other presence-carrying event types (gift, follow, like, share, ...)', async () => {
    mockSettings();
    const touchSpy = vi.spyOn(batcher, 'bufferViewerTouch');

    for (const type of ['gift', 'follow', 'like', 'share', 'subscribe'] as const) {
      await logInboundEvent(makeEvent({ type, platform: 'tiktok' }), fakeDb);
    }

    expect(touchSpy).toHaveBeenCalledTimes(5);
  });

  it('does not touch/upsert/remove for event types that carry no presence signal', async () => {
    mockSettings();
    const touchSpy = vi.spyOn(batcher, 'bufferViewerTouch');
    vi.spyOn(repo, 'bumpSessionPeakViewers').mockResolvedValue(undefined);

    await logInboundEvent(makeEvent({ type: 'viewer.count', data: { viewerCount: 12 } }), fakeDb);

    expect(touchSpy).not.toHaveBeenCalled();
  });
});
