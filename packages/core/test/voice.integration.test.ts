/** Voice triggers from a sentence to the command that goes out, on a real Postgres. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { actionRuns, actionSteps, actions } from '@streamtool/db';
import type { OutboundCommand } from '@streamtool/shared';
import express from 'express';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { RunStore } from '../src/engine/runs.js';
import type { ExecutorDeps } from '../src/executor.js';
import { registerDispatchSteps } from '../src/plugins/dispatch.js';
import { registerVoiceRoutes } from '../src/routes/voice.js';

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
  registerDispatchSteps(publisher);
  const app = express();
  app.use(express.json());
  const deps = { db: testDb.db, publisher, runs: new RunStore(testDb.db) };
  registerVoiceRoutes(app, deps as unknown as ExecutorDeps);
  server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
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

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // biome-ignore lint/suspicious/noExplicitAny: the test reads loosely typed JSON
  return { status: res.status, body: (await res.json()) as any };
};
async function blockEater(extra: Record<string, unknown> = {}) {
  const [action] = await testDb.db.insert(actions).values({ name: 'Eat blocks' }).returning();
  await testDb.db.insert(actionSteps).values({
    actionId: action.id,
    position: 0,
    stepType: 'minecraft.command',
    params: { command: 'fill ~ ~ ~ ~9 ~9 ~9 air replace {word}' },
  });
  const words = [
    { value: 'sand', forms: ['sand'] },
    { value: 'oak_log', forms: ['oak log'] },
  ];
  const trigger = { name: 'Blocks', mode: 'anywhere', words, actionId: action.id, ...extra };
  return (await call('POST', '/voice/triggers', trigger)).body;
}
const sent = () => commands.map((c) => c.payload.command);

it('runs the action once for each word, with the word in its command', async () => {
  await blockEater();
  const { body } = await call('POST', '/voice/heard', { text: 'It is and was an oak log' });
  expect(body.heard.map((h: { word: string }) => h.word)).toEqual(['sand', 'oak_log']);
  await vi.waitFor(() =>
    expect(sent()).toEqual([
      'fill ~ ~ ~ ~9 ~9 ~9 air replace sand',
      'fill ~ ~ ~ ~9 ~9 ~9 air replace oak_log',
    ]),
  );
  // Nothing of what was said stays anywhere.
  const runs = await vi.waitFor(async () => {
    const rows = await testDb.db.select().from(actionRuns);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === 'ok')).toBe(true);
    return rows;
  });
  expect(JSON.stringify(runs)).not.toMatch(/It is and|sand|oak/);
});

it('tests a sentence without running anything', async () => {
  await blockEater();
  const { body } = await call('POST', '/voice/test', { text: 'sand' });
  expect(body.heard).toMatchObject([{ name: 'Blocks', word: 'sand' }]);
  await new Promise((done) => setTimeout(done, 100));
  expect(commands).toEqual([]);
});

it('waits between two times, and does nothing when switched off', async () => {
  const trigger = await blockEater({ cooldownSeconds: 60 });
  expect((await call('POST', '/voice/heard', { text: 'sand' })).body.heard).toHaveLength(1);
  expect((await call('POST', '/voice/heard', { text: 'sand' })).body.heard).toEqual([]);
  await call('PUT', `/voice/triggers/${trigger.id}`, {
    ...trigger,
    cooldownSeconds: 0,
    enabled: false,
  });
  expect((await call('POST', '/voice/test', { text: 'sand' })).body.heard).toEqual([]);
});

it('refuses a trigger without words', async () => {
  const bad = { name: 'x', mode: 'word', words: [], actionId: null };
  expect((await call('POST', '/voice/triggers', bad)).status).toBe(400);
});
