/**
 * Regression: with a separate bot account, connecting asks Twitch whether the bot is a moderator.
 * When Twitch refused that (streamer token without moderation:read) the whole connection failed,
 * so connecting a bot took chat down.
 */
import type { Database } from '@streamtool/db';
import { TWITCH_SCOPES } from '@streamtool/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { checkUserMod, chatOptions } = vi.hoisted(() => ({
  checkUserMod: vi.fn(),
  chatOptions: [] as { isAlwaysMod?: boolean }[],
}));

vi.mock('ioredis', () => ({
  Redis: class {
    quit = async () => 'OK';
  },
}));
vi.mock('@twurple/api', () => ({
  ApiClient: class {
    moderation = { checkUserMod };
  },
}));
vi.mock('./auth.js', () => ({
  buildAuth: async () => ({
    authProvider: {},
    streamerUserId: '1',
    streamerUsername: 'streamer',
    botUserId: '2',
    sessionKey: 'k',
  }),
}));
vi.mock('./scopes.js', () => ({ syncGrantedScopes: async () => () => false }));
vi.mock('./eventsub.js', () => ({
  EventSubClient: class {
    connect() {}
    disconnect() {}
  },
}));
vi.mock('./reconcile.js', () => ({
  StreamReconciler: class {
    start() {}
    stop() {}
  },
}));
vi.mock('./guests.js', () => ({
  GuestChannels: class {
    start() {}
    stop() {}
  },
}));
vi.mock('./commands.js', () => ({ subscribeToCommands: () => {} }));
vi.mock('./chat.js', () => ({
  TwitchChatClient: class {
    constructor(options: { isAlwaysMod?: boolean }) {
      chatOptions.push(options);
    }
    connect() {}
    disconnect() {}
  },
}));

import { TwitchConnector } from './connector.js';

describe('connecting with a separate bot account', () => {
  let connector: TwitchConnector;

  beforeEach(() => {
    chatOptions.length = 0;
    connector = new TwitchConnector();
  });
  afterEach(() => connector.disconnect());

  const connect = () => connector.connect({ db: {} as Database, redisUrl: 'redis://x' });

  it('still connects chat, at the normal rate limit, when the moderator check is refused', async () => {
    checkUserMod.mockRejectedValue(new Error('missing scope moderation:read'));
    await connect();
    expect(connector.isConnected()).toBe(true);
    expect(chatOptions[0]?.isAlwaysMod).toBe(false);
  });

  it('uses the moderator rate limit when Twitch confirms the bot is a moderator', async () => {
    checkUserMod.mockResolvedValue(true);
    await connect();
    expect(chatOptions[0]?.isAlwaysMod).toBe(true);
  });

  it('asks the streamer for the scope the moderator check needs', () => {
    expect(TWITCH_SCOPES).toContain('moderation:read');
  });
});
