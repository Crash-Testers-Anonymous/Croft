/** The chat feature steps and the moderation hook against a real Postgres. */
import { automodRules, overlaySettings } from '@streamtool/db';
import { type OutboundCommand, type StreamEvent, toyObsKey } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { handleChatFeatureEvent } from '../src/chat-features.js';
import { registerChatFeatureSteps } from '../src/plugins/builtin/chat-features.js';
import { actionStepRegistry } from '../src/plugins/registry.js';
import { invalidateAutomodRulesCache } from '../src/repo/automod.js';
import * as repo from '../src/repo/chat-features.js';

describe('chat feature steps', () => {
  let testDb: TestDatabase;
  let commands: OutboundCommand[] = [];
  const kept = new Map<string, string>();
  const publisher = {
    set: async (key: string, value: string) => kept.set(key, value),
    publish: async (_channel: string, message: string) => {
      commands.push(JSON.parse(message));
      return 1;
    },
  } as unknown as Redis;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    registerChatFeatureSteps({ db: testDb.db, publisher, wsBroadcast: () => {} });
  }, 90_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    invalidateAutomodRulesCache();
    commands = [];
  });

  const event = (
    type: string,
    data: Record<string, unknown> = {},
    userId = 'u1',
    platform = 'twitch',
  ): StreamEvent => ({
    id: 'e',
    timestamp: new Date().toISOString(),
    platform: platform as StreamEvent['platform'],
    type: type as StreamEvent['type'],
    source: { userId, username: `${userId}name`, displayName: `${userId}Name` },
    data,
  });

  const run = (stepType: string, e: StreamEvent, params: Record<string, unknown> = {}) => {
    const step = actionStepRegistry.get(stepType);
    if (!step) throw new Error(`no step ${stepType}`);
    return step.execute(
      {
        event: e,
        getVariable: async () => null,
        setVariable: async () => {},
        emit: async () => {},
        log: () => {},
      },
      params,
    );
  };

  const open = (overlay: string, settings: Record<string, unknown>) =>
    testDb.db.insert(overlaySettings).values({ overlay, settings });
  const overlayPushes = (type: string) =>
    commands.filter((c) => c.target === 'overlays' && c.payload.type === type);
  const chatReplies = () => commands.filter((c) => c.type === 'chat.send');

  const say = (text: string, messageId: string, userId = 'u1') =>
    handleChatFeatureEvent(
      testDb.db,
      publisher,
      event('chat.message', { text, messageId, userLevel: 'everyone' }, userId),
    );

  it('highlights the message a mod replies to, and drops it when it is deleted', async () => {
    await say('look at this', 'm1');
    await run(
      'highlight.show',
      event('chat.command', { command: 'highlight', args: [], parentMessageId: 'm1' }, 'mod'),
    );
    expect(overlayPushes('highlight.show')[0].payload.data).toMatchObject({
      messageId: 'm1',
      text: 'look at this',
      name: 'u1Name',
    });

    commands = [];
    await handleChatFeatureEvent(
      testDb.db,
      publisher,
      event('message.delete', { messageId: 'm1' }),
    );
    expect(overlayPushes('highlight.hide')).toHaveLength(1);
    expect(await repo.getHighlight(testDb.db)).toBeNull();
  });

  it("highlights a viewer's last message by name", async () => {
    await say('first', 'm1');
    await say('second', 'm2');
    await run('highlight.show', event('chat.command', { args: ['@u1name'] }, 'mod'));
    expect((await repo.getHighlight(testDb.db))?.content).toBe('second');
  });

  it('does not show a message automod objects to', async () => {
    await testDb.db
      .insert(automodRules)
      .values({ name: 'bad', ruleType: 'word', pattern: 'nasty' });
    await say('nasty words', 'm1');
    await run('highlight.show', event('chat.command', { args: ['u1name'] }, 'mod'));
    expect(await repo.getHighlight(testDb.db)).toBeNull();
    expect(overlayPushes('highlight.show')).toEqual([]);
  });

  it('a timeout removes the viewer from the highlight and the questions', async () => {
    await open('highlight', { questionsOpen: true });
    await run('qna.ask', event('chat.command', { args: ['why?'], messageId: 'q1' }));
    await run('qna.next', event('chat.command', {}, 'mod'));
    expect((await repo.getHighlight(testDb.db))?.kind).toBe('question');
    await handleChatFeatureEvent(testDb.db, publisher, event('timeout', {}));
    expect(await repo.getHighlight(testDb.db)).toBeNull();
    expect(await repo.listQuestions(testDb.db)).toEqual([]);
  });

  it('collects questions only while Q&A is open', async () => {
    await run('qna.ask', event('chat.command', { args: ['why?'] }));
    expect(await repo.listQuestions(testDb.db)).toEqual([]);
    expect(commands).toEqual([]);

    await open('highlight', { questionsOpen: true });
    await run('qna.ask', event('chat.command', { args: ['why', '', 'though?'] }));
    expect((await repo.listQuestions(testDb.db)).map((q) => q.content)).toEqual(['why though?']);
    expect(chatReplies()).toHaveLength(1);
  });

  it('refuses a question automod objects to', async () => {
    await open('highlight', { questionsOpen: true });
    await testDb.db
      .insert(automodRules)
      .values({ name: 'bad', ruleType: 'word', pattern: 'nasty' });
    await run('qna.ask', event('chat.command', { args: ['nasty?'] }));
    expect(await repo.listQuestions(testDb.db)).toEqual([]);
  });

  it('paints only while the canvas is open; only a mod may clear it', async () => {
    const size = { width: 32, height: 18 };
    const paint = (args: string[], userLevel = 'everyone') =>
      run('pixel.paint', event('chat.command', { args, userLevel }));
    await paint(['2', '3', 'pink']);
    expect(await repo.listPixels(testDb.db, size)).toEqual([]);

    await open('pixel-canvas', { open: true });
    await paint(['2', '3', 'pink']);
    await paint(['99', '3', 'pink']);
    expect(await repo.listPixels(testDb.db, size)).toEqual([{ x: 1, y: 2, colour: '#38bdf8' }]);
    expect(overlayPushes('pixel.set')).toHaveLength(1);

    await paint(['clear']);
    expect(await repo.listPixels(testDb.db, size)).toHaveLength(1);
    await paint(['clear'], 'moderator');
    expect(await repo.listPixels(testDb.db, size)).toEqual([]);
    expect(overlayPushes('pixel.clear')).toHaveLength(1);
  });

  it('paints from a channel point redemption, which can never clear', async () => {
    await open('pixel-canvas', { open: true });
    await run('pixel.paint', event('redeem', { userInput: '1 1 green' }));
    await run('pixel.paint', event('redeem', { userInput: 'clear', userLevel: 'moderator' }));
    expect(await repo.listPixels(testDb.db, { width: 32, height: 18 })).toHaveLength(1);
  });

  it('plays a toy, and drives OBS only when a source is named', async () => {
    await run('toy.play', event('redeem'), { toy: 'barrel-roll' });
    expect(commands.map((c) => c.target)).toEqual(['overlays']);
    commands = [];
    await run('toy.play', event('redeem'), {
      toy: 'barrel-roll',
      sceneName: 'Live',
      sourceName: 'Cam',
    });
    // Not sent yet: the toy may wait behind others. The overlay says when it starts.
    expect(commands.map((c) => c.target)).toEqual(['overlays']);
    const { id } = commands[0].payload.data as { id: string };
    expect(JSON.parse(kept.get(toyObsKey(id)) as string)).toMatchObject({
      action: 'ToyBarrelRoll',
      sceneName: 'Live',
      sourceName: 'Cam',
    });
    expect((await run('toy.play', event('redeem'), { toy: 'nope' })).ok).toBe(false);
  });

  it('grants a badge to the sender and tells the chat overlays', async () => {
    await repo.createBadge(testDb.db, { name: 'Regular' });
    const result = await run('badge.grant', event('redeem'), { badge: 'Regular' });
    expect(result.ok).toBe(true);
    expect(await repo.listGrants(testDb.db)).toHaveLength(1);
    expect(overlayPushes('badges.update').map((c) => c.payload.overlay)).toEqual([
      'chat-box',
      'chat-box-horizontal',
    ]);
  });
});
