import type { OutboundCommand } from '@streamtool/shared';
import { describe, expect, it, vi } from 'vitest';
import { type CommandHandlerDeps, createCommandHandler } from './commands.js';

function fakeDeps(opts: {
  channelsList?: () => Promise<{ data: { items?: unknown[] } }>;
  liveChatId?: string | null;
}) {
  const insert = vi.fn(() => Promise.resolve({ data: {} }));
  const channelsList = vi.fn(opts.channelsList ?? (() => Promise.resolve({ data: { items: [] } })));
  const youtube = {
    channels: { list: channelsList },
    liveChatMessages: { insert },
  };
  const liveChatId = 'liveChatId' in opts ? opts.liveChatId : 'chat1';
  const deps: CommandHandlerDeps = {
    poller: {
      currentLiveChatId: liveChatId,
      currentLiveChatIds: liveChatId ? [liveChatId] : [],
      currentBroadcastId: liveChatId ? 'b1' : null,
      currentBroadcastIds: liveChatId ? ['b1'] : [],
    } as never,
    streamerAuth: { youtube } as never,
    botAuth: null,
    // Runs the job immediately instead of through the real token-bucket queue — the rate
    // limiting itself isn't what these tests are about.
    sendLimiter: { enqueue: (job: () => Promise<void>) => void job() } as never,
    banManager: {} as never,
  };
  return { deps, insert, channelsList };
}

function accountageCommand(payload: Record<string, unknown>): OutboundCommand {
  return { target: 'youtube', type: 'youtube.accountage', payload };
}

describe('youtube handleCommand — youtube.accountage', () => {
  it("reports the caller's account age using their channelId directly (no username lookup)", async () => {
    const publishedAt = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(); // 3d ago
    const { deps, insert, channelsList } = fakeDeps({
      channelsList: () => Promise.resolve({ data: { items: [{ snippet: { publishedAt } }] } }),
    });
    const handler = createCommandHandler(deps);
    await handler(accountageCommand({ userId: 'channel1', username: 'SomeViewer' }));
    expect(channelsList).toHaveBeenCalledWith({ part: ['snippet'], id: ['channel1'] });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: expect.objectContaining({
          snippet: expect.objectContaining({
            textMessageDetails: { messageText: "SomeViewer's account is 3d old." },
          }),
        }),
      }),
    );
  });

  it('reports it could not look up the account when channels.list returns no items', async () => {
    const { deps, insert } = fakeDeps({});
    const handler = createCommandHandler(deps);
    await handler(accountageCommand({ userId: 'channel1', username: 'SomeViewer' }));
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: expect.objectContaining({
          snippet: expect.objectContaining({
            textMessageDetails: { messageText: "Could not look up SomeViewer's account." },
          }),
        }),
      }),
    );
  });

  it('replies with a friendly error instead of throwing when channels.list fails', async () => {
    const { deps, insert } = fakeDeps({
      channelsList: () => Promise.reject(new Error('quota exceeded')),
    });
    const handler = createCommandHandler(deps);
    await handler(accountageCommand({ userId: 'channel1', username: 'SomeViewer' }));
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: expect.objectContaining({
          snippet: expect.objectContaining({
            textMessageDetails: {
              messageText: "Couldn't check account age right now — try again in a bit.",
            },
          }),
        }),
      }),
    );
  });

  it('drops the command (no crash) when there is no active live chat', async () => {
    const { deps, insert, channelsList } = fakeDeps({ liveChatId: null });
    const handler = createCommandHandler(deps);
    await handler(accountageCommand({ userId: 'channel1', username: 'SomeViewer' }));
    expect(channelsList).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });
});

describe('youtube handleCommand — mod.timeout', () => {
  it('passes the durationSeconds core publishes through to the ban manager', async () => {
    const { deps } = fakeDeps({});
    const timeoutUser = vi.fn(() => Promise.resolve());
    deps.banManager = { timeoutUser } as never;
    const handler = createCommandHandler(deps);
    await handler({
      target: 'youtube',
      type: 'mod.timeout',
      payload: { userId: 'u1', username: 'SomeViewer', durationSeconds: 120 },
    });
    expect(timeoutUser).toHaveBeenCalledWith(deps.streamerAuth, 'chat1', 'u1', 'SomeViewer', 120);
  });
});

describe('youtube handleCommand — mod.unban by viewer', () => {
  it('lifts the timed bans of that viewer (panic "undo removals")', async () => {
    const { deps } = fakeDeps({});
    const liftForUser = vi.fn();
    deps.banManager = { liftForUser } as never;
    await createCommandHandler(deps)({
      target: 'youtube',
      type: 'mod.unban',
      payload: { userId: 'channel1' },
    });
    expect(liftForUser).toHaveBeenCalledWith(deps.streamerAuth, 'channel1');
  });
});

describe('youtube handleCommand — title pushes', () => {
  it('still runs the next push after a database write failed', async () => {
    const { deps } = fakeDeps({});
    const down = () => Promise.reject(new Error('database down'));
    const select = vi.fn(() => ({ from: () => ({ where: down }) }));
    deps.db = { select, update: () => ({ set: () => ({ where: down }) }), insert: down } as never;
    const handler = createCommandHandler(deps);
    const push: OutboundCommand = {
      target: 'youtube',
      type: 'stream.update_info',
      payload: { batchId: 'b', title: 't' },
    };
    await expect(handler(push)).rejects.toThrow();
    const first = select.mock.calls.length;
    await expect(handler(push)).rejects.toThrow();
    expect(select.mock.calls.length).toBeGreaterThan(first);
  });
});

describe('youtube handleCommand — a title without a push', () => {
  it('names the live vertical broadcast by the same rule as a push', async () => {
    const { deps } = fakeDeps({});
    const live = (id: string, boundStreamId: string) => ({
      id,
      snippet: { title: 'old', actualStartTime: new Date().toISOString() },
      contentDetails: { boundStreamId },
    });
    const update = vi.fn(async (_: unknown) => ({}));
    const list = vi.fn(async (q: { id?: string[]; broadcastStatus?: string }) => ({
      data: {
        items: q.id
          ? [{ snippet: {} }]
          : q.broadcastStatus === 'active'
            ? [live('b1', 's1'), live('b2', 's2')]
            : [],
      },
    }));
    deps.streamerAuth = { youtube: { liveBroadcasts: { list, update } } } as never;
    (deps.poller as { currentBroadcastIds: string[] }).currentBroadcastIds = ['b1', 'b2'];
    const config = { youtubeVerticalStreamId: 's2', youtubeVerticalPrefix: 'V: ' };
    const where = () => Promise.resolve([{ config }]);
    deps.db = { select: () => ({ from: () => ({ where }) }) } as never;

    await createCommandHandler(deps)({
      target: 'youtube',
      type: 'stream.update_info',
      payload: { title: 'Hi' },
    });

    expect(
      update.mock.calls.map(
        ([c]) => (c as { requestBody: { snippet: { title: string } } }).requestBody.snippet.title,
      ),
    ).toEqual(['Hi', 'V: Hi [Shorts]']);
  });
});
