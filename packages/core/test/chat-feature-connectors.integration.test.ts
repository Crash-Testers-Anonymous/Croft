/**
 * The chat features fed with what the Twitch and YouTube connectors really publish, against a real
 * Postgres. Only twurple and the Redis publish are faked.
 */
import { automodRules, overlaySettings } from '@streamtool/db';
import type { OutboundCommand, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { mapLiveChatMessageToEvent } from '../../youtube/src/events.js';
import { handleChatFeatureEvent } from '../src/chat-features.js';
import { registerChatFeatureSteps } from '../src/plugins/builtin/chat-features.js';
import { actionStepRegistry } from '../src/plugins/registry.js';
import { invalidateAutomodRulesCache } from '../src/repo/automod.js';
import * as repo from '../src/repo/chat-features.js';

const twurple = vi.hoisted(() => ({
  // biome-ignore lint/suspicious/noExplicitAny: the fake hands twurple-shaped objects to handlers
  handlers: new Map<string, (...args: any[]) => unknown>(),
  // biome-ignore lint/suspicious/noExplicitAny: published drafts are read loosely
  published: [] as any[],
}));
vi.mock('@twurple/chat', () => ({
  ChatClient: class {
    constructor() {
      // biome-ignore lint/correctness/noConstructorReturn: every on<Event> records its handler
      return new Proxy(this, {
        get: (_target, name: string) => (handler: (...args: unknown[]) => unknown) =>
          twurple.handlers.set(name, handler),
      });
    }
  },
}));
vi.mock('../../twitch/src/redis.js', () => ({
  publishEvent: async (_redis: unknown, draft: unknown) => {
    twurple.published.push(draft);
  },
}));
const { TwitchChatClient } = await import('../../twitch/src/chat.js');

describe('chat features with connector events', () => {
  let testDb: TestDatabase;
  let commands: OutboundCommand[] = [];
  const publisher = {
    publish: async (_channel: string, message: string) => {
      commands.push(JSON.parse(message));
      return 1;
    },
  } as unknown as Redis;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    registerChatFeatureSteps({ db: testDb.db, publisher, wsBroadcast: () => {} });
    new TwitchChatClient({ authProvider: {} as never, channelLogin: 'streamer', publisher });
  }, 90_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    invalidateAutomodRulesCache();
    commands = [];
  });

  const stamp = (draft: Omit<StreamEvent, 'id' | 'timestamp'>): StreamEvent => ({
    ...draft,
    id: 'e',
    timestamp: new Date().toISOString(),
  });

  const twitch = async (handler: string, ...args: unknown[]) => {
    const before = twurple.published.length;
    await twurple.handlers.get(handler)?.(...args);
    await vi.waitFor(() => expect(twurple.published.length).toBeGreaterThan(before));
    const event = stamp(twurple.published.at(-1));
    await handleChatFeatureEvent(testDb.db, publisher, event);
    return event;
  };
  const chatMsg = (id: string, userId: string, more: Record<string, unknown> = {}) => ({
    id,
    userInfo: { userId, displayName: `User ${userId}`, ...more },
    emoteOffsets: new Map(),
    bits: 0,
    isCheer: false,
    isReply: false,
  });
  const say = (text: string, id: string, userId = '42', more: Record<string, unknown> = {}) =>
    twitch('onMessage', '#streamer', `user${userId}`, text, chatMsg(id, userId, more));
  const replyHighlight = (parentId: string, parentText: string, parentUserId = '42') =>
    twitch('onMessage', '#streamer', 'mod', `@user${parentUserId} !highlight`, {
      ...chatMsg('r1', '7', { isMod: true }),
      isReply: true,
      parentMessageId: parentId,
      parentMessageText: parentText,
      parentMessageUserId: parentUserId,
      parentMessageUserName: `user${parentUserId}`,
      parentMessageUserDisplayName: `User ${parentUserId}`,
    });

  const youtube = async (snippet: Record<string, unknown>, author: Record<string, unknown>) => {
    const draft = mapLiveChatMessageToEvent({
      id: `yt${twurple.published.length}-${Math.random()}`,
      snippet,
      authorDetails: author,
    } as never);
    const event = stamp(draft as never);
    await handleChatFeatureEvent(testDb.db, publisher, event);
    return event;
  };
  const youtubeSays = (text: string, author: Record<string, unknown>) =>
    youtube({ type: 'textMessageEvent', textMessageDetails: { messageText: text } }, author);

  const run = (stepType: string, event: StreamEvent) =>
    actionStepRegistry.get(stepType)?.execute(
      {
        event,
        getVariable: async () => null,
        setVariable: async () => {},
        emit: async () => {},
        log: () => {},
      },
      {},
    );
  const shown = async () => (await repo.getHighlight(testDb.db))?.content ?? null;

  describe('a reply with !highlight', () => {
    it('shows an older message nothing was removed from', async () => {
      await run('highlight.show', await replyHighlight('old', 'from long ago'));
      expect(await shown()).toBe('from long ago');
    });

    it('never shows a deleted message, buffered or not', async () => {
      await say('rude', 'm1');
      await twitch('onMessageRemove', '#streamer', 'm1', { userName: 'user42' });
      await run('highlight.show', await replyHighlight('m1', 'rude'));
      await twitch('onMessageRemove', '#streamer', 'never-buffered', { userName: 'user42' });
      await run('highlight.show', await replyHighlight('never-buffered', 'also rude'));
      expect(await shown()).toBeNull();
    });

    it('never shows an older message of a timed-out or banned viewer', async () => {
      const gone = { targetUserId: '42', userName: 'user42' };
      await twitch('onTimeout', '#streamer', 'user42', 600, gone);
      await run('highlight.show', await replyHighlight('old', 'rude'));
      await twitch('onBan', '#streamer', 'user43', { targetUserId: '43', userName: 'user43' });
      await run('highlight.show', await replyHighlight('old2', 'rude', '43'));
      expect(await shown()).toBeNull();
      // What the viewer writes after the timeout is an ordinary message again.
      await say('sorry', 'm9');
      await run('highlight.show', await replyHighlight('m9', 'sorry'));
      expect(await shown()).toBe('sorry');
    });

    it('never shows a message that /clear wiped', async () => {
      await say('before', 'm1');
      await twitch('onChatClear', '#streamer', {});
      await run('highlight.show', await replyHighlight('m1', 'before'));
      await run('highlight.show', await replyHighlight('older', 'even earlier'));
      expect(await shown()).toBeNull();
    });
  });

  it('/clear takes the screen down and keeps the waiting questions', async () => {
    await testDb.db
      .insert(overlaySettings)
      .values({ overlay: 'highlight', settings: { questionsOpen: true } });
    await run('qna.ask', await say('!ask first?', 'q1'));
    await run('qna.ask', await say('!ask second?', 'q2'));
    await run('qna.next', await say('!next', 'n1', '7', { isMod: true }));
    expect(await shown()).toBe('first?');

    await twitch('onChatClear', '#streamer', {});

    expect(await shown()).toBeNull();
    expect((await repo.listQuestions(testDb.db)).map((q) => [q.content, q.status])).toEqual([
      ['second?', 'queued'],
    ]);
    await run('qna.next', await say('!next', 'n2', '7', { isMod: true }));
    expect(await shown()).toBe('second?');
  });

  it("judges a question by its asker's level when it is shown too", async () => {
    await testDb.db
      .insert(overlaySettings)
      .values({ overlay: 'highlight', settings: { questionsOpen: true } });
    await testDb.db
      .insert(automodRules)
      .values({ name: 'links', ruleType: 'word', pattern: 'http', exemptAtLevel: 'subscriber' });
    await run('qna.ask', await say('!ask is http ok?', 'q1', '50', { isSubscriber: true }));
    await run('qna.next', await say('!next', 'n1', '7', { isMod: true }));
    expect(await shown()).toBe('is http ok?');
  });

  describe('!highlight <viewer>', () => {
    it('finds a Twitch display name with spaces in it', async () => {
      await say('hello there', 'm1', '42');
      await run('highlight.show', await say('!highlight User 42', 'c1', '7', { isMod: true }));
      expect(await shown()).toBe('hello there');
    });

    it.each(['Ana Maria', '@anamaria'])('finds the YouTube viewer %s', async (name) => {
      await youtubeSays('hi from youtube', { channelId: 'UC1', displayName: name });
      const asked = await youtubeSays(`!highlight ${name.replace('@', '')}`, {
        channelId: 'UC2',
        displayName: 'Mod',
        isChatModerator: true,
      });
      await run('highlight.show', asked);
      expect(await shown()).toBe('hi from youtube');
    });
  });
});
