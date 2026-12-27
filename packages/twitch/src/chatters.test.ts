import { describe, expect, it, vi } from 'vitest';
import { ChattersPoller } from './chatters.js';

/** The getters of Twurple's HelixChatChatter. */
const chatter = { userId: '42', userName: 'alice', userDisplayName: 'Alice' };

function setup(live: boolean) {
  const getChattersPaginated = vi.fn(() => ({ getAll: async () => [chatter] }));
  const api = {
    asUser: vi.fn((_user: string, run: (ctx: unknown) => unknown) =>
      run({ chat: { getChattersPaginated } }),
    ),
  };
  const replace = vi.fn(async () => 1);
  const poller = new ChattersPoller(
    {} as never,
    api as never,
    'streamer',
    'bot',
    () => live,
    replace,
  );
  return { poller, api, replace, getChattersPaginated };
}

describe('ChattersPoller', () => {
  it('records who is in chat, with their user id, as the moderator', async () => {
    const { poller, api, replace, getChattersPaginated } = setup(true);
    await poller.tick();
    expect(api.asUser).toHaveBeenCalledWith('bot', expect.any(Function));
    expect(getChattersPaginated).toHaveBeenCalledWith('streamer');
    expect(replace).toHaveBeenCalledWith({}, 'twitch', [
      { userId: '42', username: 'alice', displayName: 'Alice' },
    ]);
  });

  it('asks nothing and clears the list while offline', async () => {
    const { poller, api, replace } = setup(false);
    await poller.tick();
    expect(api.asUser).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith({}, 'twitch', []);
  });
});
