/** "Remove from everything" and its undo, on a real Postgres. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  gameQueueEntries,
  qnaQuestions,
  raffleEntries,
  raffles,
  screenBlocks,
} from '@streamtool/db';
import type { OutboundCommand } from '@streamtool/shared';
import express from 'express';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import type { ExecutorDeps } from '../src/executor.js';
import { registerScreenGameRoutes } from '../src/routes/screen-games.js';

describe('removing a viewer from everything', () => {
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
    registerScreenGameRoutes(app, { db: testDb.db, publisher } as ExecutorDeps);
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
    commands = [];
  });

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const sent = (type: string) => commands.filter((c) => c.type === type);
  const spammer = { platform: 'twitch', userId: 'u1', username: 'spammer' };
  const other = { platform: 'twitch', userId: 'u2', username: 'friend' };

  it('takes only that viewer out of the lists, and tells the overlays and speech', async () => {
    const { db } = testDb;
    await db.insert(gameQueueEntries).values([spammer, other]);
    const [open, closed] = await db
      .insert(raffles)
      .values([
        { name: 'now', status: 'open' },
        { name: 'before', status: 'closed' },
      ])
      .returning();
    await db.insert(raffleEntries).values([
      { raffleId: open.id, ...spammer },
      { raffleId: open.id, ...other },
      { raffleId: closed.id, ...spammer },
    ]);
    const question = { displayName: 'x', content: 'buy my thing' };
    await db.insert(qnaQuestions).values([
      { ...spammer, ...question },
      { ...other, ...question },
    ]);

    expect((await call('POST', '/viewers/remove', spammer)).status).toBe(200);

    expect((await db.select().from(gameQueueEntries)).map((e) => e.userId)).toEqual(['u2']);
    const entries = await db.select().from(raffleEntries);
    expect(entries.map((e) => [e.raffleId, e.userId])).toEqual([
      [open.id, 'u2'],
      [closed.id, 'u1'], // a finished raffle keeps its history
    ]);
    expect((await db.select().from(qnaQuestions)).map((q) => q.userId)).toEqual(['u2']);
    expect(await db.select().from(screenBlocks)).toMatchObject([
      { platform: 'twitch', viewer: 'u1', name: 'spammer', source: 'manual', until: null },
    ]);
    expect(sent('viewer.remove').map((c) => [c.target, c.payload])).toEqual([
      ['overlays', spammer],
      ['tts', spammer],
    ]);
  });

  it('can be undone from the list of hidden viewers', async () => {
    await call('POST', '/viewers/remove', spammer);
    const [block] = await testDb.db.select().from(screenBlocks);
    await call('DELETE', `/screen-games/blocks/${block.id}`);
    expect(await testDb.db.select().from(screenBlocks)).toEqual([]);
    expect(sent('viewer.restore').map((c) => [c.target, c.payload])).toEqual([
      ['overlays', { platform: 'twitch', userId: 'u1', username: 'spammer' }],
    ]);
  });

  it('refuses a request that names nobody', async () => {
    const nobody = { platform: 'twitch', userId: '', username: '' };
    expect((await call('POST', '/viewers/remove', nobody)).status).toBe(400);
    expect(commands).toEqual([]);
  });
});
