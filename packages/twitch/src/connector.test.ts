/**
 * Regression: with a separate bot account, connecting asks Twitch whether the bot is a moderator.
 * When Twitch refused that (streamer token without moderation:read) the whole connection failed,
 * so connecting a bot took chat down.
 */
import type { Database } from '@streamtool/db';
import { TWITCH_SCOPES } from '@streamtool/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { checkUserMod, chatOptions, running } = vi.hoisted(() => ({
  checkUserMod: vi.fn(),
  /** What is running now; a failed connection must leave nothing behind. */
  running: { eventSub: 0, reconciler: 0, chatFails: false },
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
    connect() {
      running.eventSub++;
    }
    disconnect() {
      running.eventSub--;
    }
  },
}));
vi.mock('./reconcile.js', () => ({
  StreamReconciler: class {
    start() {
      running.reconciler++;
    }
    stop() {
      running.reconciler--;
    }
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
    connect() {
      if (running.chatFails) throw new Error('no chat');
    }
    disconnect() {}
  },
}));

import { TwitchConnector } from './connector.js';

describe('connecting with a separate bot account', () => {
  let connector: TwitchConnector;

  beforeEach(() => {
    chatOptions.length = 0;
    Object.assign(running, { eventSub: 0, reconciler: 0, chatFails: false });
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

  it('stops everything it started when connecting fails, so retries do not pile up', async () => {
    checkUserMod.mockResolvedValue(true);
    running.chatFails = true;
    await connect();
    expect(connector.isConnected()).toBe(false);
    expect(running).toMatchObject({ eventSub: 0, reconciler: 0 });
  });

  it('asks the streamer for the scope the moderator check needs', () => {
    expect(TWITCH_SCOPES).toContain('moderation:read');
  });
});
