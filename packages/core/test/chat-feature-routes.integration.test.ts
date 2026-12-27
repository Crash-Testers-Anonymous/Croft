/** Dashboard API for the highlight, Q&A, badges, toys and canvas, on a real Postgres. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { actionSteps, actions, automodRules, qnaQuestions } from '@streamtool/db';
import type { OutboundCommand } from '@streamtool/shared';
import express from 'express';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import type { ExecutorDeps } from '../src/executor.js';
import { invalidateAutomodRulesCache } from '../src/repo/automod.js';
import * as repo from '../src/repo/chat-features.js';
import { registerChatFeatureRoutes } from '../src/routes/chat-features.js';

describe('chat feature routes', () => {
  let testDb: TestDatabase;
  let server: Server;
  let base: string;
  let commands: OutboundCommand[] = [];
  const publisher = {
    publish: async (_channel: string, message: string) => {
      commands.push(JSON.parse(message));
      return 1;
    },
  } as unknown as Redis;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    const app = express();
    app.use(express.json());
    registerChatFeatureRoutes(app, { db: testDb.db, publisher } as ExecutorDeps);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 90_000);
  afterAll(async () => {
    server.close();
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    invalidateAutomodRulesCache();
    commands = [];
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // biome-ignore lint/suspicious/noExplicitAny: the test reads loosely typed JSON
    return { status: res.status, body: (await res.json()) as any };
  };
  const line = (content: string) => ({
    platform: 'twitch',
    messageId: 'm1',
    userId: 'u1',
    username: 'viewer',
    displayName: 'Viewer',
    content,
  });

  it('shows a clicked chat message and hides it again', async () => {
    await repo.recordChatMessage(testDb.db, { ...line('hello'), userLevel: 'everyone' });
    const [recent] = (await call('GET', '/chat/recent')).body.messages;
    expect((await call('POST', '/highlight', { id: recent.id })).status).toBe(200);
    expect((await call('GET', '/highlight')).body.highlight.content).toBe('hello');
    await call('DELETE', '/highlight');
    expect((await call('GET', '/highlight')).body.highlight).toBeNull();
    expect(commands.map((c) => c.payload.type)).toEqual(['highlight.show', 'highlight.hide']);
    expect((await call('POST', '/highlight', { id: 999999 })).status).toBe(404);
  });

  it('goes through the questions', async () => {
    await repo.addQuestion(testDb.db, line('first?'));
    await repo.addQuestion(testDb.db, line('second?'));
    await call('POST', '/questions/next');
    expect((await call('GET', '/highlight')).body.highlight.content).toBe('first?');
    const listed = (await call('GET', '/questions')).body.questions;
    const second = listed.find((q: { content: string }) => q.content === 'second?');
    await call('POST', `/questions/${second.id}/show`);
    expect((await call('GET', '/highlight')).body.highlight.content).toBe('second?');
    await call('DELETE', '/questions');
    expect((await call('GET', '/questions')).body.questions).toEqual([]);
    expect((await call('GET', '/highlight')).body.highlight).toBeNull();
  });

  it('takes the shown question off screen when it is removed', async () => {
    await repo.addQuestion(testDb.db, line('first?'));
    await call('POST', '/questions/next');
    const [q] = (await call('GET', '/questions')).body.questions;
    await call('DELETE', `/questions/${q.id}`);
    expect((await call('GET', '/highlight')).body.highlight).toBeNull();
  });

  it('manages badges and tells the chat overlays', async () => {
    const created = await call('POST', '/chat-badges', {
      name: 'Regular',
      symbol: 'star',
      colour: '#39ff14',
    });
    expect(created.status).toBe(200);
    expect((await call('POST', '/chat-badges', { name: 'Regular' })).status).toBe(409);
    const bad = { name: 'X', image: '../secret.png' };
    expect((await call('POST', '/chat-badges', bad)).status).toBe(400);
    const grant = { badge: 'Regular', platform: 'twitch', username: 'viewer' };
    expect((await call('POST', '/chat-badges/grants', grant)).status).toBe(200);
    expect((await call('GET', '/chat-badges')).body.grants).toEqual([
      { badge: 'Regular', platform: 'twitch', username: 'viewer' },
    ]);
    await call('DELETE', '/chat-badges/grants', grant);
    expect((await call('GET', '/chat-badges')).body.grants).toEqual([]);
    await call('DELETE', `/chat-badges/${created.body.badge.id}`);
    expect((await call('GET', '/chat-badges')).body.badges).toEqual([]);
    expect(commands.every((c) => c.payload.type === 'badges.update')).toBe(true);
    expect(commands.length).toBeGreaterThan(0);
  });

  it('plays a test toy and clears the canvas', async () => {
    expect((await call('POST', '/toys/play', { toy: 'roses' })).status).toBe(200);
    expect((await call('POST', '/toys/play', { toy: 'nope' })).status).toBe(400);
    await repo.paintPixel(testDb.db, {
      x: 0,
      y: 0,
      colour: '#ffffff',
      platform: 'twitch',
      userId: 'u1',
    });
    await call('DELETE', '/pixels');
    expect(await repo.listPixels(testDb.db, { width: 32, height: 18 })).toEqual([]);
    expect(commands.map((c) => c.payload.type)).toEqual(['toy.play', 'pixel.clear']);
  });

  it('says a question was refused, and keeps the one on screen', async () => {
    await repo.addQuestion(testDb.db, line('first?'));
    await repo.addQuestion(testDb.db, line('nasty one?'));
    await call('POST', '/questions/next');
    await testDb.db
      .insert(automodRules)
      .values({ name: 'bad', ruleType: 'word', pattern: 'nasty' });
    invalidateAutomodRulesCache();

    const refused = await call('POST', '/questions/next');

    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain('bad');
    const listed = (await call('GET', '/questions')).body.questions;
    expect(listed.map((q: { status: string }) => q.status)).toEqual(['showing', 'blocked']);
    expect((await call('GET', '/highlight')).body.highlight.content).toBe('first?');
    await call('DELETE', '/questions');
    expect(await testDb.db.select().from(qnaQuestions)).toEqual([]);
  });

  it('switches a seeded command on and off, and never an own one of the same name', async () => {
    const add = async (name: string, stepType: string) => {
      const [action] = await testDb.db.insert(actions).values({ name, enabled: false }).returning();
      await testDb.db
        .insert(actionSteps)
        .values({ actionId: action.id, position: 0, stepType, params: {} });
    };
    await add('!ask', 'qna.ask');
    await add('!pixel', 'chat.send');
    const state = async () => (await call('GET', '/chat-features/commands')).body.commands;
    expect(await state()).toEqual({ highlight: 'absent', ask: 'off', pixel: 'absent' });

    await call('POST', '/chat-features/commands/ask', { enabled: true });
    await call('POST', '/chat-features/commands/pixel', { enabled: true });

    expect(await state()).toEqual({ highlight: 'absent', ask: 'on', pixel: 'absent' });
    const rows = await testDb.db.select().from(actions);
    expect(rows.find((a) => a.name === '!pixel')?.enabled).toBe(false);
    expect((await call('POST', '/chat-features/commands/ban', { enabled: true })).status).toBe(404);
  });
});
