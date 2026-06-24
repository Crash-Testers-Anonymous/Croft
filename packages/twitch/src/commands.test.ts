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

function fakeFollowageApiClient(opts: {
  followDate?: Date | null;
  creationDate?: Date | null;
  userByName?: { id: string; displayName: string } | null;
}) {
  const getChannelFollowers = vi.fn(() =>
    Promise.resolve({ data: opts.followDate ? [{ followDate: opts.followDate }] : [] }),
  );
  const getUserById = vi.fn(() =>
    Promise.resolve(
      opts.creationDate !== undefined && opts.creationDate !== null
        ? { creationDate: opts.creationDate }
        : null,
    ),
  );
  const getUserByName = vi.fn(() => Promise.resolve(opts.userByName ?? null));
  const inner = { channels: { getChannelFollowers }, users: { getUserById, getUserByName } };
  const api = { ...inner, asUser: (_userId: string, fn: (ctx: typeof inner) => unknown) => fn(inner) };
  return { api, getChannelFollowers, getUserById, getUserByName };
}

describe('twitch handleCommand — !followage / !accountage', () => {
  const CALLER_PAYLOAD = { userId: 'caller1', username: 'caller_username' };

  it('reports how long the caller has followed', async () => {
    const followDate = new Date(Date.now() - 25 * 60 * 60 * 1000); // 1d 1h ago
    const { api } = fakeFollowageApiClient({ followDate });
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      { target: 'twitch', type: 'twitch.followage', payload: CALLER_PAYLOAD } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith('caller_username has followed for 1d 1h.');
  });

  it("reports not following when there's no follow record", async () => {
    const { api } = fakeFollowageApiClient({ followDate: null });
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      { target: 'twitch', type: 'twitch.followage', payload: CALLER_PAYLOAD } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith('caller_username is not following.');
  });

  it('resolves a mentioned username instead of the caller when targetUsername is given', async () => {
    const followDate = new Date(Date.now() - 45 * 60_000); // 45m ago
    const { api, getChannelFollowers, getUserByName } = fakeFollowageApiClient({
      followDate,
      userByName: { id: 'other1', displayName: 'OtherViewer' },
    });
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      {
        target: 'twitch',
        type: 'twitch.followage',
        payload: { ...CALLER_PAYLOAD, targetUsername: 'otherviewer' },
      } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(getUserByName).toHaveBeenCalledWith('otherviewer');
    expect(getChannelFollowers).toHaveBeenCalledWith('b1', 'other1');
    expect(say).toHaveBeenCalledWith('OtherViewer has followed for 45m.');
  });

  it('replies with an error instead of crashing when the mentioned username does not exist', async () => {
    const { api, getChannelFollowers } = fakeFollowageApiClient({ userByName: null });
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      {
        target: 'twitch',
        type: 'twitch.followage',
        payload: { ...CALLER_PAYLOAD, targetUsername: 'nobody' },
      } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith('No Twitch user named nobody.');
    expect(getChannelFollowers).not.toHaveBeenCalled();
  });

  it("reports the caller's account age", async () => {
    const creationDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000); // 2d ago
    const { api } = fakeFollowageApiClient({ creationDate });
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      { target: 'twitch', type: 'twitch.accountage', payload: CALLER_PAYLOAD } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith("caller_username's account is 2d old.");
  });

  it('replies with a friendly error instead of dropping silently when getChannelFollowers fails (e.g. a token missing moderator:read:followers)', async () => {
    const getChannelFollowers = vi.fn(() => Promise.reject(new Error('missing scope')));
    const api = {
      channels: { getChannelFollowers },
      users: { getUserById: vi.fn(), getUserByName: vi.fn() },
      asUser: (_userId: string, fn: (ctx: unknown) => unknown) =>
        fn({ channels: { getChannelFollowers } }),
    };
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      { target: 'twitch', type: 'twitch.followage', payload: CALLER_PAYLOAD } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith("Couldn't check followage right now — try again in a bit.");
  });

  it('replies with a friendly error instead of dropping silently when getUserById fails', async () => {
    const getUserById = vi.fn(() => Promise.reject(new Error('boom')));
    const api = {
      channels: { getChannelFollowers: vi.fn() },
      users: { getUserById, getUserByName: vi.fn() },
      asUser: (_userId: string, fn: (ctx: unknown) => unknown) => fn({}),
    };
    const say = vi.fn(() => Promise.resolve());
    await handleCommand(
      { target: 'twitch', type: 'twitch.accountage', payload: CALLER_PAYLOAD } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: { say } as never },
    );
    expect(say).toHaveBeenCalledWith(
      "Couldn't check account age right now — try again in a bit.",
    );
  });

  it('throws if chat is not connected (matches chat.send behavior)', async () => {
    const { api } = fakeFollowageApiClient({});
    await expect(
      handleCommand(
        { target: 'twitch', type: 'twitch.followage', payload: CALLER_PAYLOAD } as never,
        { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: null },
      ),
    ).rejects.toThrow('chat not connected');
  });
});
