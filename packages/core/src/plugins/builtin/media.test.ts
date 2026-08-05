import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as repo from '../../repo.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';

const fakeDb = {} as Database;
const publish = vi.fn().mockResolvedValue(1);
const fakePublisher = { publish } as unknown as Redis;

registerBuiltinSteps({ db: fakeDb, publisher: fakePublisher, wsBroadcast: vi.fn() });

function makeEvent(args: string[] = []): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: { args },
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function chatMessages(): string[] {
  return publish.mock.calls
    .filter((call) => (JSON.parse(call[1] as string) as { type: string }).type === 'chat.send')
    .map(
      (call) => (JSON.parse(call[1] as string) as { payload: { message: string } }).payload.message,
    );
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('song.request', () => {
  const step = actionStepRegistry.get('song.request')!;
  const VALID_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

  it('replies with usage when no query is given', async () => {
    await step.execute(makeContext(makeEvent([])), {});
    expect(chatMessages()).toContain('Usage: !songrequest <YouTube URL>');
  });

  it('rejects a non-YouTube-looking query', async () => {
    await step.execute(makeContext(makeEvent(['not', 'a', 'url'])), {});
    expect(chatMessages()).toContain("That doesn't look like a YouTube URL.");
  });

  it('queues a valid request and dispatches media.play', async () => {
    vi.spyOn(repo, 'addSongRequest').mockResolvedValue({ ok: true, position: 4 });
    await step.execute(makeContext(makeEvent([VALID_URL])), {});
    expect(repo.addSongRequest).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'someviewer',
      VALID_URL,
      0,
    );
    const mediaPlayCall = publish.mock.calls.find(
      (call) => (JSON.parse(call[1] as string) as { type: string }).type === 'media.play',
    );
    expect(mediaPlayCall).toBeDefined();
    expect(chatMessages()).toContain("Queued! You're #4 in the song queue.");
  });

  it('surfaces a repo-level rejection (e.g. insufficient points) without queuing playback', async () => {
    vi.spyOn(repo, 'addSongRequest').mockResolvedValue({
      ok: false,
      error: 'Insufficient points.',
    });
    await step.execute(makeContext(makeEvent([VALID_URL])), {});
    expect(chatMessages()).toContain('Insufficient points.');
    const mediaPlayCall = publish.mock.calls.find(
      (call) => (JSON.parse(call[1] as string) as { type: string }).type === 'media.play',
    );
    expect(mediaPlayCall).toBeUndefined();
  });
});

describe('song.skip', () => {
  const step = actionStepRegistry.get('song.skip')!;

  it('dispatches queue.skip and confirms in chat', async () => {
    await step.execute(makeContext(makeEvent([])), {});
    const skipCall = publish.mock.calls.find(
      (call) => (JSON.parse(call[1] as string) as { type: string }).type === 'queue.skip',
    );
    expect(skipCall).toBeDefined();
    expect(chatMessages()).toContain('Skipped.');
  });
});
