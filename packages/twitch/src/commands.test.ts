import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleCommand } from './commands.js';

function fakeApiClient(opts: { checkUserMod?: () => Promise<boolean> }) {
  const checkUserMod = vi.fn(opts.checkUserMod ?? (() => Promise.resolve(true)));
  const banUser = vi.fn(() => Promise.resolve());
  const unbanUser = vi.fn(() => Promise.resolve());
  const deleteChatMessages = vi.fn(() => Promise.resolve());
  const shoutoutUser = vi.fn(() => Promise.resolve());
  const inner = {
    moderation: { checkUserMod, banUser, unbanUser, deleteChatMessages },
    chat: { shoutoutUser },
  };
  const api = {
    ...inner,
    asUser: (_userId: string, fn: (ctx: typeof inner) => unknown) => fn(inner),
  };
  return { api, checkUserMod, banUser, unbanUser, deleteChatMessages, shoutoutUser };
}

describe('twitch handleCommand — mod status gating', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('always allows mod commands when the moderator is the streamer themself', async () => {
    const { api, checkUserMod, banUser } = fakeApiClient({});
    await handleCommand({ target: 'twitch', type: 'mod.ban', payload: { userId: 'u1' } } as never, {
      broadcasterId: 'b1',
      moderatorId: 'b1',
      api: api as never,
      chat: null,
    });
    expect(checkUserMod).not.toHaveBeenCalled();
    expect(banUser).toHaveBeenCalledTimes(1);
  });

  it('skips mod.timeout instead of calling Helix when the bot is not a moderator', async () => {
    const { api, checkUserMod, banUser } = fakeApiClient({
      checkUserMod: () => Promise.resolve(false),
    });
    await handleCommand(
      { target: 'twitch', type: 'mod.timeout', payload: { userId: 'u1' } } as never,
      { broadcasterId: 'b2', moderatorId: 'bot2', api: api as never, chat: null },
    );
    expect(checkUserMod).toHaveBeenCalledWith('b2', 'bot2');
    expect(banUser).not.toHaveBeenCalled();
  });

  it('proceeds with mod.ban when the bot is confirmed a moderator', async () => {
    const { api, banUser } = fakeApiClient({ checkUserMod: () => Promise.resolve(true) });
    await handleCommand({ target: 'twitch', type: 'mod.ban', payload: { userId: 'u1' } } as never, {
      broadcasterId: 'b3',
      moderatorId: 'bot3',
      api: api as never,
      chat: null,
    });
    expect(banUser).toHaveBeenCalledTimes(1);
  });

  it('treats a failed mod-status check as not-a-moderator rather than throwing', async () => {
    const { api, banUser } = fakeApiClient({
      checkUserMod: () => Promise.reject(new Error('Helix down')),
    });
    await expect(
      handleCommand({ target: 'twitch', type: 'mod.unban', payload: { userId: 'u1' } } as never, {
        broadcasterId: 'b4',
        moderatorId: 'bot4',
        api: api as never,
        chat: null,
      }),
    ).resolves.toBeUndefined();
    expect(banUser).not.toHaveBeenCalled();
  });

  it('caches a positive mod-status result instead of re-checking every command', async () => {
    const { api, checkUserMod, banUser } = fakeApiClient({
      checkUserMod: () => Promise.resolve(true),
    });
    const deps = { broadcasterId: 'b5', moderatorId: 'bot5', api: api as never, chat: null };
    await handleCommand(
      { target: 'twitch', type: 'mod.ban', payload: { userId: 'u1' } } as never,
      deps,
    );
    await handleCommand(
      { target: 'twitch', type: 'mod.ban', payload: { userId: 'u2' } } as never,
      deps,
    );
    expect(checkUserMod).toHaveBeenCalledTimes(1);
    expect(banUser).toHaveBeenCalledTimes(2);
  });

  it('gates twitch.shoutout on moderator status too', async () => {
    const { api, shoutoutUser } = fakeApiClient({ checkUserMod: () => Promise.resolve(false) });
    await handleCommand(
      { target: 'twitch', type: 'twitch.shoutout', payload: { toBroadcasterId: 'u1' } } as never,
      { broadcasterId: 'b6', moderatorId: 'bot6', api: api as never, chat: null },
    );
    expect(shoutoutUser).not.toHaveBeenCalled();
  });

  it('does not gate non-mod-scoped commands like chat.send', async () => {
    const say = vi.fn(() => Promise.resolve());
    const { api } = fakeApiClient({});
    await handleCommand(
      { target: 'twitch', type: 'chat.send', payload: { message: 'hi' } } as never,
      { broadcasterId: 'b7', moderatorId: 'bot7', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith('hi');
  });
});
