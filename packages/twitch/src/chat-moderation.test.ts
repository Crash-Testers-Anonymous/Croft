/** What a moderator does in Twitch chat, and replying with !highlight. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// biome-ignore lint/suspicious/noExplicitAny: the fake hands twurple-shaped objects to handlers
const handlers = new Map<string, (...args: any[]) => unknown>();
// biome-ignore lint/suspicious/noExplicitAny: published drafts are read loosely
const published: any[] = [];

vi.mock('@twurple/chat', () => ({
  ChatClient: class {
    constructor() {
      // biome-ignore lint/correctness/noConstructorReturn: every on<Event> records its handler
      return new Proxy(this, {
        get: (_target, name: string) => (handler: (...args: unknown[]) => unknown) =>
          handlers.set(name, handler),
      });
    }
  },
}));
vi.mock('./redis.js', () => ({
  publishEvent: async (_redis: unknown, draft: unknown) => {
    published.push(draft);
  },
}));

const { TwitchChatClient } = await import('./chat.js');

describe('Twitch chat moderation and replies', () => {
  beforeEach(() => {
    handlers.clear();
    published.length = 0;
    new TwitchChatClient({
      authProvider: {} as never,
      channelLogin: 'Streamer',
      publisher: {} as never,
    });
  });

  const emit = async (name: string, ...args: unknown[]) => {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`no ${name} handler`);
    await handler(...args);
    await new Promise((resolve) => setImmediate(resolve));
    return published.at(-1);
  };

  it('publishes chat.clear for /clear', async () => {
    expect(await emit('onChatClear', '#streamer', {})).toMatchObject({
      platform: 'twitch',
      type: 'chat.clear',
    });
  });

  it('publishes timeouts, bans and single deletions', async () => {
    const msg = { targetUserId: '42', userName: 'viewer' };
    expect(await emit('onTimeout', '#streamer', 'viewer', 600, msg)).toMatchObject({
      type: 'timeout',
      source: { userId: '42' },
    });
    expect(await emit('onBan', '#streamer', 'viewer', msg)).toMatchObject({
      type: 'ban',
      source: { userId: '42' },
    });
    expect(await emit('onMessageRemove', '#streamer', 'abc', msg)).toMatchObject({
      type: 'message.delete',
      data: { messageId: 'abc' },
    });
  });

  const reply = (text: string) =>
    emit('onMessage', '#streamer', 'mod', text, {
      id: 'm2',
      userInfo: { userId: '7', isMod: true },
      isReply: true,
      parentMessageId: 'm1',
      parentMessageText: 'the original',
      parentMessageUserId: '42',
      parentMessageUserName: 'viewer',
      parentMessageUserDisplayName: 'Viewer',
    });

  it('reads !highlight sent as a reply, with the message replied to', async () => {
    expect(await reply('@Viewer !highlight')).toMatchObject({
      type: 'chat.command',
      data: {
        command: 'highlight',
        args: [],
        parentMessageId: 'm1',
        parentMessageText: 'the original',
        parentUserId: '42',
        parentUserName: 'viewer',
        parentDisplayName: 'Viewer',
      },
    });
  });

  it('leaves every other reply as the ordinary message it was', async () => {
    const event = await reply('@Viewer !lurk');
    expect(event.type).toBe('chat.message');
    expect(event.data.text).toBe('@Viewer !lurk');
    expect(event.data.parentMessageId).toBeUndefined();
  });
});
